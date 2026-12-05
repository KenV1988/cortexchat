'use client';

import { ArrowUp, Bot, Check, ChevronDown, Clock, Cloud, Cpu, Globe, Paperclip, Plus, Search, ShieldCheck, Square } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { MODES, api, type Mode, type ModelsInfo } from '../../lib/client/api';
import { pastedName, uploadDocument, type AttachmentInfo, type CollectionRow, type DocumentRow } from '../../lib/client/knowledgeTypes';
import { SHELL_EVENTS } from '../../lib/client/shortcuts';
import type { MessageKey } from '../../lib/i18n';
import { useT } from '../../lib/i18n/client';
import { AttachmentChips, type PendingAttachment } from '../knowledge/AttachmentChips';
import { Badge, IconButton, Menu, MenuCheckItem, MenuItem, MenuLabel, MenuRadioGroup, MenuSeparator, cn } from '../ui';

export interface SendExtras {
  attachments: AttachmentInfo[];
  collectionIds: string[];
  /** A specific model (`provider:id`) chosen for this message. Absent: the app chooses. */
  model?: string;
}

interface Props {
  /** Absent for a conversation that has not been created yet. */
  conversationId?: string | undefined;
  /** A temporary chat keeps no draft. */
  temporary?: boolean | undefined;
  onSend: (text: string, extras: SendExtras) => void;
  onStop: () => void;
  /** True while a reply is being generated: Send becomes Stop. Typing stays possible. */
  streaming: boolean;
  /** Absent until the saved mode has been read. */
  mode?: Mode | undefined;
  onModeChange?: ((mode: Mode) => void) | undefined;
  model?: string | undefined;
  onModelChange?: ((model: string | undefined) => void) | undefined;
  /** True when hosted models are switched off (Private offline mode or CORTEXCHAT_LOCAL_ONLY). */
  localOnly?: boolean | undefined;
  /** True when the environment forces local-only, so leaving Private mode would not re-enable hosted models. */
  localOnlyLocked?: boolean | undefined;
  /** Starts the typed text as an agent task instead of sending it as a message. */
  onAgentTask?: ((text: string) => void) | undefined;
  /** Starts the typed text as an internet research task. */
  onResearch?: ((text: string, collectionIds: string[]) => void) | undefined;
  onFind?: (() => void) | undefined;
  /** Knowledge collections that can be switched on for a message. */
  collections?: CollectionRow[] | undefined;
  /** The conversation's project: its collections are searched without being selected. */
  projectId?: string | null | undefined;
  onError?: ((message: string) => void) | undefined;
}

const MAX_ATTACHMENTS = 10;
const MAX_HEIGHT = 240;
const PILL = 'flex h-control-sm items-center gap-1 rounded-md px-2 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50';

function draftKey(conversationId: string | undefined): string {
  return `cortexchat-draft:${conversationId ?? 'new'}`;
}

export function Composer({ conversationId, temporary, onSend, onStop, streaming, mode, onModeChange, model, onModelChange, localOnly, localOnlyLocked, onAgentTask, onResearch, onFind, collections, projectId, onError }: Props) {
  const t = useT();
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [hasText, setHasText] = useState(false);
  const [models, setModels] = useState<ModelsInfo['models']>([]);
  const uploads = useRef(new Map<string, AbortController>());
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const resize = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
    setHasText(el.value.trim().length > 0);
  }, []);

  // An unsent message survives a reload of this window. Temporary chats keep nothing.
  useEffect(() => {
    if (temporary) return;
    try {
      const saved = sessionStorage.getItem(draftKey(conversationId));
      if (saved && ref.current && !ref.current.value) {
        ref.current.value = saved;
        resize();
      }
    } catch {
      /* no storage: no drafts */
    }
  }, [conversationId, temporary, resize]);

  const saveDraft = useCallback(() => {
    if (temporary) return;
    try {
      const value = ref.current?.value ?? '';
      if (value) sessionStorage.setItem(draftKey(conversationId), value);
      else sessionStorage.removeItem(draftKey(conversationId));
    } catch {
      /* ignore */
    }
  }, [conversationId, temporary]);

  useEffect(() => {
    const focus = () => ref.current?.focus();
    window.addEventListener(SHELL_EVENTS.focusComposer, focus);
    return () => window.removeEventListener(SHELL_EVENTS.focusComposer, focus);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<ModelsInfo>('/api/models')
      .then((info) => !cancelled && setModels(info.models.filter((m) => m.available && !m.disabled)))
      .catch(() => undefined); // the picker then offers only "Automatic"
    return () => {
      cancelled = true;
    };
  }, [localOnly]);

  const patch = useCallback((key: string, change: Partial<PendingAttachment>) => {
    setAttachments((prev) => prev.map((a) => (a.key === key ? { ...a, ...change } : a)));
  }, []);

  const addFiles = useCallback(
    (files: Array<{ file: Blob; name: string }>) => {
      const room = MAX_ATTACHMENTS - attachmentsRef.current.length;
      if (files.length > room) onError?.(t('composer.tooManyFiles', { count: MAX_ATTACHMENTS }));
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
            patch(key, { uploading: false, error: error instanceof Error && error.message ? error.message : t('composer.uploadFailed') });
          })
          .finally(() => uploads.current.delete(key));
      }
    },
    [onError, patch, t],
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

  /** The typed text, or nothing (with the cursor put back in the box) when there is none. */
  function typed(): string | undefined {
    const text = ref.current?.value.trim();
    if (!text) ref.current?.focus();
    return text || undefined;
  }

  function startResearch() {
    const text = typed();
    if (text) onResearch?.(text, selected);
    else onError?.(t('composer.typeFirst'));
  }

  function startAgent() {
    const text = typed();
    if (text) onAgentTask?.(text);
    else onError?.(t('composer.typeFirst'));
  }

  function submit() {
    const text = ref.current?.value.trim();
    if (!text) {
      if (attachments.length) onError?.(t('composer.needText'));
      ref.current?.focus();
      return;
    }
    // While a reply is being written the text stays in the box; nothing is lost.
    if (streaming || uploading) return;
    onSend(text, {
      attachments: sendable.map((a) => ({ id: a.document!.id, filename: a.filename, kind: a.document!.kind, status: a.document!.status, sizeBytes: a.sizeBytes })),
      collectionIds: selected,
      ...(model ? { model } : {}),
    });
    for (const a of attachments) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    // Files that were refused are dropped with the message; nothing of them was stored.
    setAttachments([]);
    if (ref.current) ref.current.value = '';
    resize();
    saveDraft();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an input method is composing a character confirms that character; it does not send.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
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
  const activeMode = mode ?? 'auto';
  const chosen = models.find((m) => m.key === model);
  const collectionCount = selected.length + ofProject.length;

  return (
    <div
      className="bg-surface shrink-0 px-3 pt-1 pb-3 sm:px-6"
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
      <div className={cn('border-line-strong bg-surface shadow-raised focus-within:border-accent mx-auto w-full max-w-reading rounded-xl border', dragging && 'border-accent bg-accent-soft')}>
        {attachments.length > 0 && (
          <div className="px-3 pt-2">
            <AttachmentChips items={attachments} onRemove={remove} />
          </div>
        )}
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
        <textarea
          ref={ref}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onInput={() => {
            resize();
            saveDraft();
          }}
          rows={1}
          aria-label={t('composer.label')}
          aria-describedby="composer-hint"
          placeholder={dragging ? t('composer.dropHere') : t('composer.placeholder')}
          className="text-fg placeholder:text-fg-subtle block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[0.9375rem] leading-relaxed outline-none focus-visible:outline-none"
          data-testid="composer-input"
        />
        <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <Menu
            side="top"
            trigger={
              <IconButton label={t('composer.more')} size="sm" data-testid="composer-more">
                <Plus size={16} aria-hidden />
              </IconButton>
            }
          >
            {onResearch && (
              <MenuItem
                icon={<Globe size={14} aria-hidden />}
                disabled={streaming || Boolean(localOnly)}
                hint={localOnly ? t('composer.researchOff') : undefined}
                onSelect={startResearch}
              >
                {t('composer.research')}
              </MenuItem>
            )}
            {onAgentTask && (
              <MenuItem
                icon={<Bot size={14} aria-hidden />}
                disabled={streaming}
                onSelect={startAgent}
              >
                {t('composer.agent')}
              </MenuItem>
            )}
            {onFind && (
              <MenuItem icon={<Search size={14} aria-hidden />} onSelect={onFind}>
                {t('composer.find')}
              </MenuItem>
            )}
            {!conversationId && !temporary && (
              <MenuItem icon={<Clock size={14} aria-hidden />} onSelect={() => window.location.assign('/?temporary=1')}>
                {t('composer.temporary')}
              </MenuItem>
            )}
            {(available.length > 0 || ofProject.length > 0) && (
              <div data-testid="composer-collections">
                <MenuSeparator />
                <MenuLabel>{t('composer.collections')}</MenuLabel>
                {ofProject.map((c) => (
                  <MenuItem key={c.id} disabled icon={<Check size={14} aria-hidden />} hint={t('composer.ofProject')}>
                    {c.name}
                  </MenuItem>
                ))}
                {available.map((c) => (
                  <MenuCheckItem key={c.id} checked={selected.includes(c.id)} onChange={(checked) => setSelected((prev) => (checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)))}>
                    <span data-testid="collection-toggle">{c.name}</span>
                  </MenuCheckItem>
                ))}
              </div>
            )}
          </Menu>
          <IconButton label={t('composer.attach')} title={t('composer.attachHint')} size="sm" onClick={() => fileRef.current?.click()} data-testid="composer-attach">
            <Paperclip size={16} aria-hidden />
          </IconButton>
          {onResearch && (
            <IconButton label={t('composer.research')} title={localOnly ? t('composer.researchOff') : t('composer.research')} size="sm" className="hidden sm:inline-flex" disabled={streaming || Boolean(localOnly)} onClick={startResearch} data-testid="composer-research">
              <Globe size={16} aria-hidden />
            </IconButton>
          )}
          {onAgentTask && (
            <IconButton label={t('composer.agent')} size="sm" className="hidden sm:inline-flex" disabled={streaming} onClick={startAgent} data-testid="composer-agent">
              <Bot size={16} aria-hidden />
            </IconButton>
          )}

          <Menu
            side="top"
            trigger={
              <button type="button" disabled={!mode || !onModeChange} className={PILL} aria-label={t('composer.modeLabel', { mode: t(`composer.mode.${activeMode}.label` as MessageKey) })} data-testid="composer-mode">
                {t(`composer.mode.${activeMode}.label` as MessageKey)}
                <ChevronDown size={13} aria-hidden />
              </button>
            }
          >
            <MenuLabel>{t('composer.modeTitle')}</MenuLabel>
            <MenuRadioGroup<Mode> value={activeMode} onChange={(next) => onModeChange?.(next)} options={MODES.map((m) => ({ value: m.id, label: t(`composer.mode.${m.id}.label` as MessageKey), hint: t(`composer.mode.${m.id}.hint` as MessageKey) }))} />
          </Menu>

          <Menu
            side="top"
            trigger={
              <button type="button" className={cn(PILL, 'min-w-0')} aria-label={t('composer.modelLabel', { model: chosen ? chosen.id : t('composer.modelAuto') })} data-testid="composer-model">
                {chosen?.hosted ? <Cloud size={13} className="text-cloud shrink-0" aria-hidden /> : <Cpu size={13} className="shrink-0" aria-hidden />}
                <span className="max-w-32 truncate sm:max-w-48">{chosen ? chosen.id : t('composer.modelAuto')}</span>
                <ChevronDown size={13} className="shrink-0" aria-hidden />
              </button>
            }
          >
            <MenuLabel>{t('composer.modelTitle')}</MenuLabel>
            <MenuRadioGroup<string>
              value={chosen ? chosen.key : ''}
              onChange={(next) => onModelChange?.(next || undefined)}
              options={[
                { value: '', label: t('composer.modelAuto'), hint: t('composer.modelAutoHint') },
                ...models.map((m) => ({
                  value: m.key,
                  label: (
                    <span className="flex items-center gap-2">
                      <span className="truncate font-mono text-sm">{m.id}</span>
                      <Badge tone={m.hosted ? 'cloud' : 'local'}>{m.hosted ? t('common.cloud') : t('common.local')}</Badge>
                    </span>
                  ),
                })),
              ]}
            />
            {models.length === 0 && (
              <p className="text-fg-muted px-2 py-1 text-xs">
                {t('composer.noModels')}{' '}
                <Link href="/models" className="text-accent-fg underline">
                  {t('composer.openModels')}
                </Link>
              </p>
            )}
          </Menu>

          {collectionCount > 0 && (
            <Badge tone="accent" className="ml-1 hidden sm:inline-flex">
              {t('composer.collectionsOn', { count: collectionCount })}
            </Badge>
          )}
          {localOnly && (
            <span className="text-local ml-1 hidden items-center gap-1 text-xs md:flex" title={t('composer.localOnlyHint')} data-testid="composer-local-only">
              <ShieldCheck size={13} aria-hidden />
              {t('composer.localOnly')}
              {localOnlyLocked ? ` ${t('composer.localOnlyLocked')}` : ''}
            </span>
          )}

          <span className="flex-1" />
          {streaming ? (
            <IconButton label={t('composer.stop')} variant="secondary" onClick={onStop} className="rounded-full" data-testid="composer-stop">
              <Square size={13} fill="currentColor" aria-hidden />
            </IconButton>
          ) : (
            <IconButton label={uploading ? t('composer.waitUpload') : t('composer.send')} variant="primary" onClick={submit} disabled={uploading || !hasText} className="rounded-full" data-testid="composer-send">
              <ArrowUp size={17} aria-hidden />
            </IconButton>
          )}
        </div>
      </div>
      <p id="composer-hint" className="text-fg-subtle mx-auto mt-1.5 w-full max-w-reading px-1 text-center text-2xs">
        {streaming ? t('composer.hintStreaming') : t('composer.hint')}
      </p>
    </div>
  );
}
