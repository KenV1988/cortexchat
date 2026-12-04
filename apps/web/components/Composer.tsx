'use client';

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { MODES, api, type Mode } from '../lib/client/api';
import { pastedName, uploadDocument, type AttachmentInfo, type CollectionRow, type DocumentRow } from '../lib/client/knowledgeTypes';
import { AttachmentChips, type PendingAttachment } from './knowledge/AttachmentChips';

export interface SendExtras {
  attachments: AttachmentInfo[];
  collectionIds: string[];
}

interface Props {
  onSend: (text: string, extras: SendExtras) => void;
  onStop: () => void;
  /** True while a reply is being generated: Send becomes Stop. Typing stays possible. */
  streaming: boolean;
  /** Absent until the saved mode has been read. */
  mode?: Mode | undefined;
  onModeChange?: (mode: Mode) => void;
  /** True when hosted models are switched off (Private offline mode or CORTEXCHAT_LOCAL_ONLY). */
  localOnly?: boolean | undefined;
  /** True when the environment forces local-only, so leaving Private mode would not re-enable hosted models. */
  localOnlyLocked?: boolean | undefined;
  /** Starts the typed text as an agent task instead of sending it as a message. */
  onAgentTask?: (text: string) => void;
  /** Starts the typed text as an internet research task. */
  onResearch?: (text: string, collectionIds: string[]) => void;
  /** Knowledge collections that can be switched on for a message. */
  collections?: CollectionRow[] | undefined;
  /** The conversation's project: its collections are searched without being selected. */
  projectId?: string | null | undefined;
  onError?: (message: string) => void;
}

const MAX_ATTACHMENTS = 10;

export function Composer({ onSend, onStop, streaming, mode, onModeChange, localOnly, localOnlyLocked, onAgentTask, onResearch, collections, projectId, onError }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const uploads = useRef(new Map<string, AbortController>());
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const patch = useCallback((key: string, change: Partial<PendingAttachment>) => {
    setAttachments((prev) => prev.map((a) => (a.key === key ? { ...a, ...change } : a)));
  }, []);

  const addFiles = useCallback(
    (files: Array<{ file: Blob; name: string }>) => {
      const room = MAX_ATTACHMENTS - attachmentsRef.current.length;
      if (files.length > room) onError?.(`At most ${MAX_ATTACHMENTS} files can be attached to one message.`);
      for (const { file, name } of files.slice(0, Math.max(room, 0))) {
        const key = crypto.randomUUID();
        const controller = new AbortController();
        uploads.current.set(key, controller);
        const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
        setAttachments((prev) => [...prev, { key, filename: name, sizeBytes: file.size, uploading: true, ...(previewUrl ? { previewUrl } : {}) }]);
        uploadDocument(file, name, {}, controller.signal)
          .then(({ document }) => patch(key, { uploading: false, document }))
          .catch((error: unknown) => {
            if (controller.signal.aborted) return;
            patch(key, { uploading: false, error: error instanceof Error ? error.message : 'The upload failed.' });
          })
          .finally(() => uploads.current.delete(key));
      }
    },
    [onError, patch],
  );

  // While a file is being read, ask for its state until it settles.
  const busyIds = attachments.filter((a) => a.document && (a.document.status === 'queued' || a.document.status === 'processing')).map((a) => a.document!.id);
  const busyKey = busyIds.join(',');
  useEffect(() => {
    if (!busyKey) return;
    const timer = setInterval(() => {
      api<{ documents: DocumentRow[] }>(`/api/documents?ids=${encodeURIComponent(busyKey)}`)
        .then(({ documents }) => {
          setAttachments((prev) => prev.map((a) => (a.document ? { ...a, document: documents.find((d) => d.id === a.document!.id) ?? a.document } : a)));
        })
        .catch(() => undefined);
    }, 800);
    return () => clearInterval(timer);
  }, [busyKey]);

  function remove(key: string) {
    const item = attachmentsRef.current.find((a) => a.key === key);
    uploads.current.get(key)?.abort();
    if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
    // Removing a stored file deletes it; if it is still being read, that is stopped first.
    if (item?.document) void fetch(`/api/documents/${encodeURIComponent(item.document.id)}`, { method: 'DELETE' }).catch(() => undefined);
    setAttachments((prev) => prev.filter((a) => a.key !== key));
  }

  const uploading = attachments.some((a) => a.uploading);
  const sendable = attachments.filter((a) => a.document && !a.error);

  function submit() {
    const text = ref.current?.value.trim();
    if (!text) {
      if (attachments.length) onError?.('Write what you want to know about the attached file, then send.');
      ref.current?.focus();
      return;
    }
    if (streaming || uploading) return;
    onSend(text, {
      attachments: sendable.map((a) => ({ id: a.document!.id, filename: a.filename, kind: a.document!.kind, status: a.document!.status, sizeBytes: a.sizeBytes })),
      collectionIds: selected,
    });
    for (const a of attachments) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    // Files that were refused are dropped with the message; nothing of them was stored.
    setAttachments([]);
    if (ref.current) ref.current.value = '';
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...e.clipboardData.files];
    if (files.length === 0) return; // ordinary text paste
    e.preventDefault();
    addFiles(files.map((file) => ({ file, name: file.name && file.name !== 'image.png' ? file.name : pastedName(file.type) })));
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const files = [...e.dataTransfer.files];
    if (files.length) addFiles(files.map((file) => ({ file, name: file.name })));
  }

  const available = (collections ?? []).filter((c) => !projectId || c.projectId !== projectId);
  const ofProject = (collections ?? []).filter((c) => projectId && c.projectId === projectId);

  return (
    <div
      className={`border-t border-[var(--border)] p-4 ${dragging ? 'bg-[var(--bg-subtle)]' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      data-testid="composer"
    >
      <AttachmentChips items={attachments} onRemove={remove} />
      <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-2">
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          data-testid="composer-file-input"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) addFiles(files.map((file) => ({ file, name: file.name })));
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="rounded-xl border border-[var(--border)] px-2 py-1.5 text-sm hover:bg-[var(--bg-subtle)]"
          title="Attach files or pictures. They are stored and read on this computer. You can also drop them here or paste a screenshot."
          aria-label="Attach files"
          data-testid="composer-attach"
        >
          📎
        </button>
        <textarea
          ref={ref}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          rows={1}
          aria-label="Message"
          placeholder={dragging ? 'Drop files to attach them…' : 'Message cortexchat…'}
          className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none"
        />
        {streaming ? (
          <button onClick={onStop} className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-sm">
            Stop
          </button>
        ) : (
          <button onClick={submit} disabled={uploading} className="rounded-xl bg-[var(--accent)] px-3 py-1.5 text-sm text-white disabled:opacity-50" title={uploading ? 'Wait for the upload to finish' : undefined}>
            Send
          </button>
        )}
      </div>
      <div className="mx-auto mt-1 flex max-w-3xl flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
        <label className="flex items-center gap-1">
          Mode
          <select
            value={mode ?? 'auto'}
            disabled={!mode || streaming || !onModeChange}
            onChange={(e) => onModeChange?.(e.target.value as Mode)}
            title={MODES.find((m) => m.id === (mode ?? 'auto'))?.hint}
            className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-[var(--text)]"
          >
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        {(available.length > 0 || ofProject.length > 0) && (
          <details className="relative" data-testid="composer-collections">
            <summary className="cursor-pointer rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[var(--text)]">
              Documents{selected.length + ofProject.length > 0 ? ` (${selected.length + ofProject.length})` : ''}
            </summary>
            <div className="absolute bottom-7 left-0 z-10 w-72 rounded-md border border-[var(--border)] bg-[var(--bg)] p-2 shadow-lg">
              <p className="mb-1">Collections searched for your messages. Passages found are placed in the prompt and listed under the reply.</p>
              {ofProject.map((c) => (
                <label key={c.id} className="flex items-center gap-2 py-0.5">
                  <input type="checkbox" checked disabled />
                  <span className="truncate text-[var(--text)]">{c.name}</span>
                  <span>project · {c.documentCount}</span>
                </label>
              ))}
              {available.map((c) => (
                <label key={c.id} className="flex items-center gap-2 py-0.5">
                  <input type="checkbox" checked={selected.includes(c.id)} onChange={(e) => setSelected((prev) => (e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)))} data-testid="collection-toggle" />
                  <span className="truncate text-[var(--text)]">{c.name}</span>
                  <span>{c.documentCount}</span>
                </label>
              ))}
            </div>
          </details>
        )}
        {onAgentTask && (
          <button
            type="button"
            disabled={streaming}
            data-testid="composer-agent"
            title="Work on this in steps with tools (read files, propose changes, run checks) inside a folder you approved. Asks before changing anything."
            className="rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[var(--text)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
            onClick={() => {
              const text = ref.current?.value.trim();
              if (!text) {
                ref.current?.focus();
                return;
              }
              onAgentTask(text);
            }}
          >
            Run as agent task
          </button>
        )}
        {onResearch && (
          <button
            type="button"
            disabled={streaming}
            data-testid="composer-research"
            title={localOnly ? 'Internet research is switched off while local-only / offline mode is on.' : 'Search the internet for this question, read the pages found, and write an answer with numbered sources. You confirm before anything is sent.'}
            className="rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[var(--text)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
            onClick={() => {
              const text = ref.current?.value.trim();
              if (!text) {
                ref.current?.focus();
                return;
              }
              onResearch(text, selected);
            }}
          >
            Research on the internet
          </button>
        )}
        {localOnly ? (
          <span className="text-[var(--accent)]" title="Hosted models are switched off. Nothing in this chat is sent to a model outside this computer.">
            ● Offline restrictions active — local models only{localOnlyLocked ? ' (set in .env)' : ''}
          </span>
        ) : (
          <span>{MODES.find((m) => m.id === (mode ?? 'auto'))?.hint}</span>
        )}
      </div>
    </div>
  );
}
