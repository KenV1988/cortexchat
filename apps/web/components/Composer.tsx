'use client';

import { useRef, type KeyboardEvent } from 'react';
import { MODES, type Mode } from '../lib/client/api';

interface Props {
  onSend: (text: string) => void;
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
}

export function Composer({ onSend, onStop, streaming, mode, onModeChange, localOnly, localOnlyLocked, onAgentTask }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);

  function submit() {
    const text = ref.current?.value.trim();
    if (!text || streaming) return;
    onSend(text);
    if (ref.current) ref.current.value = '';
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <div className="border-t border-[var(--border)] p-4">
      <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-2">
        <textarea
          ref={ref}
          onKeyDown={onKeyDown}
          rows={1}
          aria-label="Message"
          placeholder="Message cortexchat…"
          className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none"
        />
        {streaming ? (
          <button onClick={onStop} className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-sm">
            Stop
          </button>
        ) : (
          <button onClick={submit} className="rounded-xl bg-[var(--accent)] px-3 py-1.5 text-sm text-white">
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
