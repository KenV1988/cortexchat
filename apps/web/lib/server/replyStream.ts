import 'server-only';
import { streamAssistantReply, type ChatStreamEvent, type ReplyOptions } from './chatOrchestrator';
import { publicErrorMessage } from './http';
import { isLang, LANG_COOKIE, pickLang, type Lang } from '../i18n/core';

/** The interface language of the request (saved choice, else the browser's). Only a last fallback for the reply language. */
export function interfaceLanguage(req: Request): Lang {
  const cookie = req.headers.get('cookie') ?? '';
  for (const part of cookie.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === LANG_COOKIE) {
      const saved = decodeURIComponent(value.join('='));
      if (isLang(saved)) return saved;
    }
  }
  return pickLang(req.headers.get('accept-language'));
}

function encodeEvent(event: ChatStreamEvent): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(event) + '\n');
}

/**
 * Answers the latest user message of a conversation as a stream of
 * newline-delimited JSON events. Shared by sending a message, editing one
 * and asking for another reply, so all three go through the same pipeline
 * with the same guarantees (a reply that is cut short is still saved).
 */
export function replyStreamResponse(req: Request, conversationId: string, options: ReplyOptions = {}, extraHeaders: Record<string, string> = {}): Response {
  // Cancellation: the browser aborting the request (Stop button, closed
  // tab) and the response stream being cancelled both stop the model call.
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (req.signal.aborted) stop();
  req.signal.addEventListener('abort', stop, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: ChatStreamEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encodeEvent(event));
        } catch {
          open = false; // client went away; keep draining so the partial reply is still saved
        }
      };
      try {
        const turnOptions: ReplyOptions = { fallbackLanguage: interfaceLanguage(req), ...options };
        for await (const event of streamAssistantReply(conversationId, abort.signal, turnOptions)) send(event);
      } catch (err) {
        send({ type: 'error', message: publicErrorMessage(err, 'api/chat stream') });
      } finally {
        req.signal.removeEventListener('abort', stop);
        if (open) {
          try {
            controller.close();
          } catch {
            // already closed by cancellation
          }
        }
      }
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'X-Conversation-Id': conversationId,
      ...extraHeaders,
    },
  });
}
