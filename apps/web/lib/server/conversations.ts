import 'server-only';
import { randomUUID } from 'node:crypto';
import { describeLocator, type SourceLocator } from '@cortexchat/core';
import {
  conversationSummaries,
  conversations,
  listAllConversationMessages,
  listConversationMessages,
  messageSources,
  messages,
  type Db,
  type MessageRow,
} from '@cortexchat/db';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

export const DEFAULT_TITLES: ReadonlySet<string> = new Set(['New chat', '']);
const TITLE_MAX = 60;

/**
 * A title from the first thing the user wrote. Deterministic, language
 * neutral (no word lists) and computed without a model, so it costs nothing
 * and never waits for, or takes time from, a reply:
 *
 * - prose comes first: fenced code, quoted e-mail lines, tables and lines
 *   that are only a link are skipped (code is used only when there is
 *   nothing else);
 * - Markdown marks, HTML tags, web addresses, citation markers and
 *   invisible characters are removed; inline code keeps its text;
 * - the first sentence is used when it is a reasonable length, otherwise
 *   the text is cut at a word near 60 characters and marked with "…".
 */
export function deriveTitle(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const prose: string[] = [];
  const code: string[] = [];
  let fence: string | undefined;
  for (const raw of lines) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (marker) {
      if (!fence) fence = marker[1]![0];
      else if (marker[1]![0] === fence) fence = undefined;
      continue;
    }
    if (fence) {
      if (raw.trim()) code.push(raw);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(raw) || /^\s*>/.test(raw)) continue; // tables and quoted text
    const cleaned = cleanTitleText(raw);
    if (cleaned) prose.push(cleaned);
    else if (prose.length) break; // the first paragraph is enough
    if (prose.join(' ').length > 300) break;
  }
  let line = prose.join(' ').trim();
  if (!line) line = code.map(cleanTitleText).find(Boolean) ?? '';
  if (!line) return 'New chat';
  // One sentence is enough when it is a reasonable length.
  const sentence = /^(.{12,}?[.!?…])(\s|$)/u.exec(line);
  if (sentence?.[1] && [...sentence[1]].length <= TITLE_MAX) line = sentence[1];
  const chars = [...line];
  if (chars.length > TITLE_MAX) {
    const cut = chars.slice(0, TITLE_MAX).join('');
    const space = cut.lastIndexOf(' ');
    line = `${(space > TITLE_MAX * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—(\[{/]+$/u, '')}…`;
  }
  return line.replace(/(?<!\.)\.$/, '').replace(/[:;,]$/, '').trim() || 'New chat';
}

/** One line of the first message without Markdown, HTML, addresses or invisible characters. */
function cleanTitleText(raw: string): string {
  return (
    raw
      .normalize('NFC')
      // invisible and control characters (zero-width, BOM, bidi controls)
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
      .replace(/<\/?[a-z][^>]*>/gi, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[S\d{1,3}\]/g, '')
      .replace(/<?\b(?:https?|ftp|file):\/\/[^\s>)]+>?/gi, ' ')
      .replace(/\bwww\.[^\s)]+/gi, ' ')
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d{1,3}[.)]\s+)/, '')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])[*_]([^*_\s](?:[^*_]*[^*_\s])?)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
      .replace(/^[\s#>*\-+=_~`|]+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^["'“”„«»]+|["'“”„«»]+$/g, '')
      .trim()
  );
}

/** Gives an untitled conversation its automatic title. A title the user typed is never replaced. */
export function applyAutomaticTitle(db: Db, conversationId: string, firstUserText: string): string | undefined {
  const row = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!row || row.titleManual || row.temporary || !DEFAULT_TITLES.has(row.title)) return undefined;
  const title = deriveTitle(firstUserText);
  if (DEFAULT_TITLES.has(title)) return undefined;
  db.update(conversations).set({ title }).where(eq(conversations.id, conversationId)).run();
  return title;
}

/**
 * After the first message was edited: an automatic title that still reads
 * as the old first message follows the new wording. A title the user typed,
 * or one that no longer matches the old text, is left alone.
 */
export function retitleAfterFirstEdit(db: Db, conversationId: string, previousText: string, newText: string): string | undefined {
  const row = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!row || row.titleManual || row.temporary) return undefined;
  if (row.title !== deriveTitle(previousText) && !DEFAULT_TITLES.has(row.title)) return undefined;
  const title = deriveTitle(newText);
  if (title === row.title || DEFAULT_TITLES.has(title)) return undefined;
  db.update(conversations).set({ title }).where(eq(conversations.id, conversationId)).run();
  return title;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const EXPORT_FORMAT = 'cortexchat.conversation';
export const EXPORT_BUNDLE_FORMAT = 'cortexchat.conversations';
export const EXPORT_VERSION = 1;

export interface ExportedSource {
  n: number;
  kind: string;
  title: string;
  where: string;
  cited: boolean;
  url?: string;
}

export interface ExportedMessage {
  id: string;
  parentId: string | null;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  status: 'partial' | 'error' | null;
  model: string | null;
  provider: string | null;
  active: boolean;
  sources: ExportedSource[];
}

export interface ExportedConversation {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: number;
  conversation: { title: string; createdAt: number; updatedAt: number; pinned: boolean; archived: boolean };
  messages: ExportedMessage[];
}

function locatorText(raw: string): string {
  try {
    return describeLocator(JSON.parse(raw) as SourceLocator);
  } catch {
    return '';
  }
}

/** The conversation as data: the shown path, or every stored version with `allVersions`. No settings, keys or paths. */
export function exportConversation(db: Db, conversationId: string, options: { allVersions?: boolean; now?: number } = {}): ExportedConversation | undefined {
  const row = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!row || row.deletedAt != null) return undefined;
  const rows = (options.allVersions ? listAllConversationMessages(db, conversationId) : listConversationMessages(db, conversationId)).filter(
    (m) => m.role === 'user' || m.role === 'assistant',
  );
  const sources = new Map<string, ExportedSource[]>();
  const replyIds = rows.filter((m) => m.role === 'assistant').map((m) => m.id);
  for (let i = 0; i < replyIds.length; i += 400) {
    for (const s of db.select().from(messageSources).where(inArray(messageSources.messageId, replyIds.slice(i, i + 400))).all()) {
      const list = sources.get(s.messageId) ?? [];
      list.push({ n: s.n, kind: s.kind, title: s.title, where: locatorText(s.locator), cited: s.cited, ...(s.url ? { url: s.url } : {}) });
      sources.set(s.messageId, list);
    }
  }
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: options.now ?? Date.now(),
    conversation: { title: row.title, createdAt: row.createdAt, updatedAt: row.updatedAt, pinned: row.pinned, archived: row.archivedAt != null },
    messages: rows.map((m) => ({
      id: m.id,
      parentId: m.parentId ?? null,
      role: m.role as 'user' | 'assistant',
      content: m.content,
      createdAt: m.createdAt,
      status: (m.status as 'partial' | 'error' | null) ?? null,
      model: m.model ?? null,
      provider: m.provider ?? null,
      active: m.active,
      sources: (sources.get(m.id) ?? []).sort((a, b) => a.n - b.n),
    })),
  };
}

/** The shown path as Markdown. Sources are listed as what was supplied and whether the reply cited it. */
export function conversationMarkdown(exported: ExportedConversation): string {
  const day = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ');
  const out: string[] = [`# ${exported.conversation.title}`, '', `_${day(exported.conversation.createdAt)} UTC_`, ''];
  for (const m of exported.messages.filter((x) => x.active)) {
    const who = m.role === 'user' ? 'You' : `Assistant${m.model ? ` (${m.model})` : ''}`;
    out.push(`## ${who}`, '', m.content.trim(), '');
    if (m.status === 'partial') out.push('_This reply was stopped before it was complete._', '');
    if (m.status === 'error') out.push('_This reply ended with an error._', '');
    if (m.sources.length) {
      out.push('Sources supplied:', '');
      for (const s of m.sources) out.push(`- [S${s.n}] ${s.title}${s.where ? ` — ${s.where}` : ''}${s.url ? ` — ${s.url}` : ''}${s.cited ? ' (cited)' : ''}`);
      out.push('');
    }
  }
  return out.join('\n');
}

export function exportFilename(title: string, extension: string): string {
  const base = title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'conversation';
  return `${base}.${extension}`;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_MAX_CONVERSATIONS = 200;
const IMPORT_MAX_MESSAGES = 5000;

const importedMessage = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(400_000),
  createdAt: z.number().int().nonnegative().optional(),
  status: z.enum(['partial', 'error']).nullable().optional(),
  model: z.string().max(200).nullable().optional(),
  provider: z.string().max(100).nullable().optional(),
  active: z.boolean().optional(),
});

const importedConversation = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(EXPORT_VERSION),
  conversation: z.object({
    title: z.string().max(200),
    createdAt: z.number().int().nonnegative().optional(),
    updatedAt: z.number().int().nonnegative().optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  }),
  messages: z.array(importedMessage).max(IMPORT_MAX_MESSAGES),
});

export const importSchema = z.union([
  importedConversation,
  z.object({ format: z.literal(EXPORT_BUNDLE_FORMAT), version: z.literal(EXPORT_VERSION), conversations: z.array(importedConversation).min(1).max(IMPORT_MAX_CONVERSATIONS) }),
]);

export interface ImportResult {
  imported: Array<{ id: string; title: string; messages: number; skippedVersions: number }>;
}

/**
 * Stores exported conversations as new ones. The text is kept as written
 * and is only ever data. Nothing is learned from it: each conversation's
 * extraction checkpoint is set to its last imported message, so the memory
 * extractor starts with what is said after the import. Only the shown path
 * is imported; other versions in the file are counted and left out.
 */
export function importConversations(db: Db, input: z.infer<typeof importSchema>, options: { projectId?: string | null; now?: number } = {}): ImportResult {
  const list = input.format === EXPORT_BUNDLE_FORMAT ? input.conversations : [input];
  const now = options.now ?? Date.now();
  const imported: ImportResult['imported'] = [];
  db.transaction((tx) => {
    for (const item of list) {
      const kept = item.messages.filter((m) => m.active !== false);
      const conversationId = randomUUID();
      const title = item.conversation.title.trim().slice(0, 200) || 'Imported conversation';
      const createdAt = Math.min(item.conversation.createdAt ?? now, now);
      let last = 0;
      let parentId: string | null = null;
      let lastId: string | null = null;
      tx.insert(conversations)
        .values({ id: conversationId, title, titleManual: true, createdAt, updatedAt: now, pinned: false, archivedAt: item.conversation.archived ? now : null, projectId: options.projectId ?? null })
        .run();
      for (const m of kept) {
        const id = randomUUID();
        // Times are kept in order and never in the future, whatever the file says.
        last = Math.min(Math.max(m.createdAt ?? last + 1, last + 1), now);
        tx.insert(messages)
          .values({ id, conversationId, role: m.role, content: m.content, status: m.status ?? null, model: m.model ?? null, provider: m.provider ?? null, createdAt: last, parentId, active: true })
          .run();
        parentId = id;
        lastId = id;
      }
      if (lastId) tx.update(conversations).set({ extractedThroughAt: last, extractedThroughId: lastId }).where(eq(conversations.id, conversationId)).run();
      imported.push({ id: conversationId, title, messages: kept.length, skippedVersions: item.messages.length - kept.length });
    }
  });
  return { imported };
}

// ---------------------------------------------------------------------------
// Branch
// ---------------------------------------------------------------------------

/**
 * Starts a new conversation from an existing one: a copy of the shown path
 * up to and including `throughMessageId` (the whole path when absent). The
 * original is untouched. Copied messages are not read for memories again
 * (they were, or will be, in the original), and attached files stay with
 * the original conversation.
 */
export function branchConversation(db: Db, conversationId: string, throughMessageId?: string, options: { title?: string; now?: number } = {}): { id: string; title: string; messages: number } | undefined {
  const source = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!source || source.deletedAt != null || source.temporary) return undefined;
  const path = listConversationMessages(db, conversationId);
  const end = throughMessageId ? path.findIndex((m) => m.id === throughMessageId) : path.length - 1;
  if (end < 0) return undefined;
  const copied = path.slice(0, end + 1);
  const now = options.now ?? Date.now();
  const id = randomUUID();
  const title = (options.title?.trim() || `${source.title} (branch)`).slice(0, 200);
  db.transaction((tx) => {
    tx.insert(conversations)
      .values({
        id,
        title,
        titleManual: true,
        createdAt: now,
        updatedAt: now,
        ownerId: source.ownerId,
        projectId: source.projectId,
        folderId: source.folderId,
        memoryMode: source.memoryMode,
        isolated: source.isolated,
        noMemory: source.noMemory,
        forkedFromConversationId: conversationId,
        forkedFromMessageId: copied[copied.length - 1]?.id ?? null,
      })
      .run();
    let parentId: string | null = null;
    let last: MessageRow | undefined;
    for (const m of copied) {
      const copyId = randomUUID();
      tx.insert(messages)
        .values({ id: copyId, conversationId: id, role: m.role, content: m.content, model: m.model, provider: m.provider, category: m.category, tier: m.tier, escalated: m.escalated, status: m.status, createdAt: m.createdAt, parentId, active: true })
        .run();
      // What was supplied to a copied reply stays visible in the branch.
      for (const s of tx.select().from(messageSources).where(eq(messageSources.messageId, m.id)).all()) {
        tx.insert(messageSources).values({ ...s, id: randomUUID(), messageId: copyId }).run();
      }
      parentId = copyId;
      last = { ...m, id: copyId };
    }
    if (last) tx.update(conversations).set({ extractedThroughAt: last.createdAt, extractedThroughId: last.id }).where(eq(conversations.id, id)).run();
  });
  return { id, title, messages: copied.length };
}

/** How many summary rows a conversation has (shown in the delete preview). */
export function summaryCount(db: Db, conversationId: string): number {
  return db.select({ id: conversationSummaries.id }).from(conversationSummaries).where(eq(conversationSummaries.conversationId, conversationId)).all().length;
}
