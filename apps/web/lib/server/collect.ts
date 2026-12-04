import 'server-only';
import type { ChatParams, ProviderAdapter } from '@cortexchat/core';

/** Drains a streaming chat call into a single string. Used for internal, non-user-facing calls like summarization. */
export async function collectChat(adapter: ProviderAdapter, params: ChatParams): Promise<string> {
  let text = '';
  let finished = false;
  for await (const chunk of adapter.chat(params)) {
    text += chunk.delta;
    if (chunk.done) finished = true;
  }
  // A stream that stops without its terminal chunk was cut off; treating the
  // fragment as a complete answer would store a truncated summary.
  if (!finished) throw new Error('the model stream ended before the reply was complete');
  return text;
}
