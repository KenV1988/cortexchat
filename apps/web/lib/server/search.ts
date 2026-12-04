import 'server-only';
import { foldText, significantStems, stem, stemSearchVariants } from '@cortexchat/core';
import { LOCAL_OWNER, type Db } from '@cortexchat/db';

/**
 * Search across everything the app stores. Reads only: no model is called
 * and nothing is sent anywhere. Never returned: temporary conversations
 * and their files, deleted conversations (also while they can still be
 * restored), and versions of a message that are not the shown ones.
 */

export const SEARCH_TYPES = ['conversation', 'message', 'project', 'memory', 'document', 'collection', 'task', 'artifact'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
export const SEARCH_MAX_LIMIT = 50;

export interface SearchHit {
  type: SearchType;
  id: string;
  title: string;
  /** Plain text around the match; never HTML. */
  snippet: string;
  /** `[start, end)` offsets into `snippet` to highlight. */
  ranges: Array<[number, number]>;
  /** Where to open the result in the app. */
  href: string;
  /** Time of the item (written, updated or created), epoch ms. */
  at: number;
  projectId: string | null;
  /** Type-specific facts: a message's role and conversation, a document's place, a task's state… */
  detail: Record<string, string | number | boolean | null>;
}

export interface SearchParams {
  q: string;
  types?: SearchType[];
  /** Only items of this project. */
  projectId?: string;
  from?: number;
  to?: number;
  limit?: number;
  offset?: number;
  /** Archived conversations and their messages are searched unless this is false. */
  includeArchived?: boolean;
}

export interface SearchGroup {
  items: SearchHit[];
  /** More results exist after these. */
  hasMore: boolean;
}

export interface SearchDeps {
  db: Db;
  ownerId?: string;
  /** Memory Center search (keyword; it applies its own stemming). Absent: memories are not searched. */
  memories?(query: string, options: { projectId?: string; limit: number; offset: number }): Array<{ id: string; content: string; kind: string; projectId: string | null; createdAt: number; updatedAt: number; confirmation?: string }>;
  /** Passages of documents in the given collections. Absent: only file names are searched. */
  passages?(query: string, collectionIds: string[], limit: number): Array<{ chunkId: string; documentId: string; filename: string; where: string; text: string; collectionId: string | null; projectId: string | null; at: number }>;
}

interface Client {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
}

export interface ParsedQuery {
  /** Quoted parts: matched as exact word sequences. */
  phrases: string[];
  /** Stems of the remaining significant words. */
  stems: string[];
  /** The remaining words as typed (for name matches). */
  words: string[];
}

export function parseQuery(q: string): ParsedQuery {
  const phrases: string[] = [];
  const rest = q.replace(/"([^"]{1,200})"/g, (_all, phrase: string) => {
    if (phrase.trim()) phrases.push(phrase.trim());
    return ' ';
  });
  const words = rest.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((w) => w.length > 0);
  return { phrases, stems: significantStems(rest), words };
}

const WORD = /[\p{L}\p{N}]+/gu;

function ftsMatch(query: ParsedQuery): string {
  const parts: string[] = [];
  for (const s of query.stems) if (/^[\p{L}\p{N}]+$/u.test(s)) parts.push(`"${s}"*`);
  for (const variant of query.stems.flatMap((s) => stemSearchVariants(s))) if (/^[\p{L}\p{N}]+$/u.test(variant)) parts.push(`"${variant}"`);
  for (const phrase of query.phrases) {
    const tokens = phrase.match(WORD);
    if (tokens?.length) parts.push(`"${tokens.join(' ')}"`);
  }
  // Exact phrases must be present; words widen the search.
  const required = query.phrases.map((p) => p.match(WORD)).filter((t): t is RegExpMatchArray => Boolean(t?.length)).map((t) => `"${t.join(' ')}"`);
  if (required.length) {
    const optional = parts.filter((p) => !required.includes(p));
    return optional.length ? `(${required.join(' AND ')}) AND (${[...required, ...optional].join(' OR ')})` : required.join(' AND ');
  }
  return parts.join(' OR ');
}

/** Length-preserving fold: lower case, diacritics removed character by character. */
function foldSameLength(text: string): string {
  let out = '';
  for (const ch of text) {
    const folded = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    out += folded.length === ch.length ? folded : ch.length === 1 ? (folded[0] ?? ch) : ch;
  }
  return out;
}

/** Where the query matches in `text`: exact phrases, and words whose stem is one of the query's. */
export function matchRanges(text: string, query: ParsedQuery): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const folded = foldSameLength(text);
  for (const phrase of query.phrases) {
    const needle = foldSameLength(phrase);
    if (!needle) continue;
    for (let at = folded.indexOf(needle); at >= 0 && ranges.length < 200; at = folded.indexOf(needle, at + needle.length)) ranges.push([at, at + needle.length]);
  }
  if (query.stems.length) {
    const wanted = new Set(query.stems);
    const variants = new Set(query.stems.flatMap((s) => stemSearchVariants(s)));
    for (const m of folded.matchAll(WORD)) {
      const word = m[0];
      const s = stem(word);
      if (wanted.has(s) || variants.has(word) || query.stems.some((q) => q.length >= 3 && word.startsWith(q))) ranges.push([m.index, m.index + word.length]);
      if (ranges.length >= 200) break;
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

const SNIPPET = 220;

/** A window of `text` around its first match, with the match offsets moved into the window. */
export function makeSnippet(text: string, query: ParsedQuery): { snippet: string; ranges: Array<[number, number]> } {
  const flat = text.replace(/\s/g, ' ');
  const all = matchRanges(flat.length > 20_000 ? flat.slice(0, 20_000) : flat, query);
  const first = all[0]?.[0] ?? 0;
  let start = Math.max(0, first - 60);
  if (start > 0) {
    const space = flat.indexOf(' ', start);
    if (space >= 0 && space < first) start = space + 1;
  }
  const end = Math.min(flat.length, start + SNIPPET);
  const prefix = start > 0 ? '…' : '';
  const snippet = prefix + flat.slice(start, end) + (end < flat.length ? '…' : '');
  const ranges = all
    .filter((r) => r[0] >= start && r[0] < end)
    .map((r): [number, number] => [r[0] - start + prefix.length, Math.min(r[1], end) - start + prefix.length]);
  return { snippet, ranges };
}

/** True when a short text (a title, a name) matches the query. */
export function nameMatches(text: string, query: ParsedQuery): boolean {
  if (!text) return false;
  const folded = foldText(text);
  if (query.phrases.length && !query.phrases.every((p) => folded.includes(foldText(p)))) return false;
  if (query.phrases.length && !query.words.length) return true;
  if (!query.words.length) return false;
  const stems = new Set((folded.match(WORD) ?? []).map((w) => stem(w)));
  return query.words.some((w) => folded.includes(foldText(w))) || query.stems.some((s) => stems.has(s));
}

function page<T>(rows: T[], limit: number): { rows: T[]; hasMore: boolean } {
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

/** SQL `LIKE` patterns for the words and phrases of a query (escaped). */
function likeTerms(query: ParsedQuery): string[] {
  const terms = [...query.phrases, ...query.words.filter((w) => w.length >= 2)];
  return [...new Set(terms)].slice(0, 8).map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
}

function likeClause(columns: string[], terms: string[], phrases: number): { sql: string; params: string[] } {
  if (!terms.length) return { sql: '0', params: [] };
  const one = (term: string) => ({ sql: `(${columns.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})`, params: columns.map(() => term) });
  const required = terms.slice(0, phrases).map(one);
  const optional = terms.slice(phrases).map(one);
  const parts: string[] = [];
  const params: string[] = [];
  for (const r of required) {
    parts.push(r.sql);
    params.push(...r.params);
  }
  if (optional.length) {
    parts.push(`(${optional.map((o) => o.sql).join(' OR ')})`);
    for (const o of optional) params.push(...o.params);
  }
  return { sql: parts.join(' AND '), params };
}

export function searchEverything(deps: SearchDeps, params: SearchParams): { query: string; tookMs: number; results: Partial<Record<SearchType, SearchGroup>>; total: number } {
  const started = performance.now();
  const query = parseQuery(params.q);
  const limit = Math.min(Math.max(params.limit ?? 10, 1), SEARCH_MAX_LIMIT);
  const offset = Math.max(params.offset ?? 0, 0);
  const types = new Set<SearchType>(params.types?.length ? params.types : SEARCH_TYPES);
  const owner = deps.ownerId ?? LOCAL_OWNER;
  const client = (deps.db as unknown as { $client: Client }).$client;
  const results: Partial<Record<SearchType, SearchGroup>> = {};
  const empty = !query.phrases.length && !query.words.length;
  const terms = likeTerms(query);
  const phraseCount = Math.min(query.phrases.length, terms.length);

  /** Conditions shared by everything that hangs off a conversation `c`. */
  const visible = `c.owner_id = ? AND c.deleted_at IS NULL AND c.temporary = 0${params.includeArchived === false ? ' AND c.archived_at IS NULL' : ''}${params.projectId ? ' AND c.project_id = ?' : ''}`;
  const visibleParams: unknown[] = [owner, ...(params.projectId ? [params.projectId] : [])];
  const range = (column: string) => ({
    sql: `${params.from !== undefined ? ` AND ${column} >= ?` : ''}${params.to !== undefined ? ` AND ${column} < ?` : ''}`,
    params: [...(params.from !== undefined ? [params.from] : []), ...(params.to !== undefined ? [params.to] : [])] as unknown[],
  });
  const project = (column: string) => ({ sql: params.projectId ? ` AND ${column} = ?` : '', params: params.projectId ? [params.projectId] : [] });
  const run = <T>(sql: string, args: unknown[]): T[] => {
    try {
      return client.prepare(sql).all(...args) as T[];
    } catch {
      return [];
    }
  };

  if (types.has('conversation') && !empty) {
    const like = likeClause(['c.title'], terms, phraseCount);
    const r = range('c.updated_at');
    const rows = run<{ id: string; title: string; updatedAt: number; projectId: string | null; archivedAt: number | null; pinned: number }>(
      `SELECT c.id, c.title, c.updated_at AS updatedAt, c.project_id AS projectId, c.archived_at AS archivedAt, c.pinned
         FROM conversations c WHERE ${visible} AND ${like.sql}${r.sql} ORDER BY c.updated_at DESC LIMIT ? OFFSET ?`,
      [...visibleParams, ...like.params, ...r.params, limit + 1, offset],
    );
    const p = page(rows, limit);
    results.conversation = {
      hasMore: p.hasMore,
      items: p.rows.map((row) => ({
        type: 'conversation',
        id: row.id,
        title: row.title,
        ...snip(row.title),
        href: `/c/${row.id}`,
        at: row.updatedAt,
        projectId: row.projectId,
        detail: { archived: row.archivedAt != null, pinned: Boolean(row.pinned) },
      })),
    };
  }

  if (types.has('message') && !empty) {
    const match = ftsMatch(query);
    const r = range('msg.created_at');
    const rows = match
      ? run<{ id: string; conversationId: string; title: string; role: string; content: string; createdAt: number; projectId: string | null; archivedAt: number | null }>(
          `SELECT msg.id, msg.conversation_id AS conversationId, c.title, msg.role, msg.content, msg.created_at AS createdAt, c.project_id AS projectId, c.archived_at AS archivedAt
             FROM message_fts
             JOIN message_fts_map m ON m.id = message_fts.rowid
             JOIN messages msg ON msg.id = m.message_id
             JOIN conversations c ON c.id = msg.conversation_id
            WHERE message_fts MATCH ? AND msg.active = 1 AND ${visible}${r.sql}
            ORDER BY bm25(message_fts) LIMIT ? OFFSET ?`,
          [match, ...visibleParams, ...r.params, limit + 1, offset],
        )
      : [];
    const p = page(rows, limit);
    results.message = {
      hasMore: p.hasMore,
      items: p.rows.map((row) => ({
        type: 'message',
        id: row.id,
        title: row.title,
        ...makeSnippet(row.content, query),
        href: `/c/${row.conversationId}?m=${row.id}`,
        at: row.createdAt,
        projectId: row.projectId,
        detail: { conversationId: row.conversationId, role: row.role, archived: row.archivedAt != null },
      })),
    };
  }

  if (types.has('project') && !empty) {
    const like = likeClause(['p.name', 'p.description', 'p.aliases'], terms, phraseCount);
    const r = range('p.updated_at');
    const pr = project('p.id');
    const rows = run<{ id: string; name: string; description: string; status: string; updatedAt: number }>(
      `SELECT p.id, p.name, p.description, p.status, p.updated_at AS updatedAt FROM projects p
        WHERE p.owner_id = ? AND ${like.sql}${r.sql}${pr.sql} ORDER BY p.updated_at DESC LIMIT ? OFFSET ?`,
      [owner, ...like.params, ...r.params, ...pr.params, limit + 1, offset],
    );
    const p = page(rows, limit);
    results.project = {
      hasMore: p.hasMore,
      items: p.rows.map((row) => ({ type: 'project', id: row.id, title: row.name, ...snip(row.description || row.name), href: `/projects/${row.id}`, at: row.updatedAt, projectId: row.id, detail: { status: row.status } })),
    };
  }

  if (types.has('memory') && !empty && deps.memories) {
    const found = deps
      .memories(params.q, { ...(params.projectId ? { projectId: params.projectId } : {}), limit: limit + 1 + (params.from !== undefined || params.to !== undefined ? 100 : 0), offset })
      .filter((m) => (params.from === undefined || m.updatedAt >= params.from) && (params.to === undefined || m.updatedAt < params.to));
    const p = page(found, limit);
    results.memory = {
      hasMore: p.hasMore,
      items: p.rows.map((m) => ({
        type: 'memory',
        id: m.id,
        title: m.kind,
        ...makeSnippet(m.content, query),
        href: `/memory?id=${m.id}`,
        at: m.updatedAt,
        projectId: m.projectId,
        detail: { kind: m.kind, confirmation: m.confirmation ?? null },
      })),
    };
  }

  // Collections the search may read: every collection, or the chosen project's.
  const collections = run<{ id: string; name: string; description: string; projectId: string | null; updatedAt: number }>(
    `SELECT k.id, k.name, k.description, k.project_id AS projectId, k.updated_at AS updatedAt FROM knowledge_collections k WHERE k.owner_id = ?${params.projectId ? ' AND k.project_id = ?' : ''}`,
    [owner, ...(params.projectId ? [params.projectId] : [])],
  );

  if (types.has('collection') && !empty) {
    const matching = collections
      .filter((k) => (nameMatches(k.name, query) || nameMatches(k.description, query)) && (params.from === undefined || k.updatedAt >= params.from) && (params.to === undefined || k.updatedAt < params.to))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const p = page(matching.slice(offset, offset + limit + 1), limit);
    results.collection = {
      hasMore: p.hasMore,
      items: p.rows.map((k) => ({ type: 'collection', id: k.id, title: k.name, ...snip(k.description || k.name), href: `/knowledge?collection=${k.id}`, at: k.updatedAt, projectId: k.projectId, detail: {} })),
    };
  }

  if (types.has('document') && !empty) {
    const like = likeClause(['d.filename', 'd.title'], terms, phraseCount);
    const r = range('d.created_at');
    const pr = project('d.project_id');
    // A file is searchable when it is in a collection, or attached to a conversation that is itself searchable.
    const names = run<{ id: string; filename: string; title: string | null; kind: string; collectionId: string | null; conversationId: string | null; projectId: string | null; createdAt: number }>(
      `SELECT d.id, d.filename, d.title, d.kind, d.collection_id AS collectionId, d.conversation_id AS conversationId, d.project_id AS projectId, d.created_at AS createdAt
         FROM documents d LEFT JOIN conversations c ON c.id = d.conversation_id
        WHERE d.owner_id = ? AND d.temporary = 0 AND d.superseded = 0 AND ${like.sql}${r.sql}${pr.sql}
          AND (d.collection_id IS NOT NULL OR (c.id IS NOT NULL AND c.deleted_at IS NULL AND c.temporary = 0))
        ORDER BY d.created_at DESC LIMIT ? OFFSET ?`,
      [owner, ...like.params, ...r.params, ...pr.params, limit + 1, offset],
    );
    const items: SearchHit[] = names.map((d) => ({
      type: 'document',
      id: d.id,
      title: d.filename,
      ...snip(d.title && d.title !== d.filename ? `${d.filename} — ${d.title}` : d.filename),
      href: d.collectionId ? `/knowledge?collection=${d.collectionId}&doc=${d.id}` : d.conversationId ? `/c/${d.conversationId}?doc=${d.id}` : `/knowledge?doc=${d.id}`,
      at: d.createdAt,
      projectId: d.projectId,
      detail: { match: 'name', kind: d.kind, collectionId: d.collectionId, conversationId: d.conversationId },
    }));
    if (deps.passages && collections.length && offset === 0) {
      const seen = new Set(items.map((i) => i.id));
      for (const c of deps.passages(params.q, collections.map((k) => k.id), limit + 1)) {
        if ((params.from !== undefined && c.at < params.from) || (params.to !== undefined && c.at >= params.to)) continue;
        if (seen.has(`${c.documentId}#${c.chunkId}`)) continue;
        seen.add(`${c.documentId}#${c.chunkId}`);
        items.push({
          type: 'document',
          id: c.documentId,
          title: c.filename,
          ...makeSnippet(c.text, query),
          href: `/knowledge?${c.collectionId ? `collection=${c.collectionId}&` : ''}doc=${c.documentId}&chunk=${c.chunkId}`,
          at: c.at,
          projectId: c.projectId,
          detail: { match: 'passage', where: c.where, chunkId: c.chunkId, collectionId: c.collectionId },
        });
      }
    }
    const p = page(items, limit);
    results.document = { hasMore: p.hasMore, items: p.rows };
  }

  if (types.has('task') && !empty) {
    const like = likeClause(['t.objective'], terms, phraseCount);
    const r = range('t.created_at');
    const pr = project('t.project_id');
    const rows = run<{ id: string; objective: string; state: string; projectId: string | null; createdAt: number; updatedAt: number }>(
      `SELECT t.id, t.objective, t.state, t.project_id AS projectId, t.created_at AS createdAt, t.updated_at AS updatedAt
         FROM agent_tasks t LEFT JOIN conversations c ON c.id = t.conversation_id
        WHERE t.owner_id = ? AND ${like.sql}${r.sql}${pr.sql} AND (c.id IS NULL OR (c.deleted_at IS NULL AND c.temporary = 0))
        ORDER BY t.updated_at DESC LIMIT ? OFFSET ?`,
      [owner, ...like.params, ...r.params, ...pr.params, limit + 1, offset],
    );
    const p = page(rows, limit);
    results.task = {
      hasMore: p.hasMore,
      items: p.rows.map((t) => ({ type: 'task', id: t.id, title: t.objective.slice(0, 120), ...makeSnippet(t.objective, query), href: `/agents/${t.id}`, at: t.updatedAt, projectId: t.projectId, detail: { state: t.state } })),
    };
  }

  if (types.has('artifact') && !empty) {
    const like = likeClause(['a.filename'], terms, phraseCount);
    const r = range('a.created_at');
    const pr = project('a.project_id');
    const rows = run<{ id: string; filename: string; kind: string; status: string; projectId: string | null; conversationId: string | null; createdAt: number }>(
      `SELECT a.id, a.filename, a.kind, a.status, a.project_id AS projectId, a.conversation_id AS conversationId, a.created_at AS createdAt
         FROM artifacts a LEFT JOIN conversations c ON c.id = a.conversation_id
        WHERE a.owner_id = ? AND a.temporary = 0 AND ${like.sql}${r.sql}${pr.sql} AND (c.id IS NULL OR (c.deleted_at IS NULL AND c.temporary = 0))
        ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      [owner, ...like.params, ...r.params, ...pr.params, limit + 1, offset],
    );
    const p = page(rows, limit);
    results.artifact = {
      hasMore: p.hasMore,
      items: p.rows.map((a) => ({ type: 'artifact', id: a.id, title: a.filename, ...snip(a.filename), href: `/files?id=${a.id}`, at: a.createdAt, projectId: a.projectId, detail: { kind: a.kind, status: a.status, conversationId: a.conversationId } })),
    };
  }

  function snip(text: string): { snippet: string; ranges: Array<[number, number]> } {
    return makeSnippet(text, query);
  }

  const total = Object.values(results).reduce((n, g) => n + (g?.items.length ?? 0), 0);
  return { query: params.q, tookMs: Math.round((performance.now() - started) * 10) / 10, results, total };
}
