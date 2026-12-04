import { estimateTokens, type DocumentBlock, type NormalizedDocument, type SourceLocator } from '@cortexchat/core';

/**
 * Structure-aware chunking. A chunk is a run of blocks under the same
 * heading, on the same page / slide / sheet, up to a token target. Tables,
 * code and sheet regions are kept whole whenever they fit, and split on row
 * or line boundaries (repeating the header) when they do not. Every chunk
 * records exactly where it came from.
 */
export interface Chunk {
  seq: number;
  /** seq of the chunk that opens this chunk's section, when there is one. */
  parentSeq?: number;
  kind: 'text' | 'table' | 'code' | 'sheet' | 'slide' | 'data' | 'profile' | 'ocr';
  heading: string;
  text: string;
  tokens: number;
  locator: SourceLocator;
}

export interface ChunkOptions {
  /** Target size of a chunk in estimated tokens. */
  targetTokens: number;
  /** A single block may exceed the target up to this size before it is split. */
  maxTokens: number;
  /** Tokens of the previous chunk repeated at the start of the next one, for running prose only. */
  overlapTokens: number;
}

/** Defaults per kind of document: prose in medium pieces, code and tables in whole units, slides one per chunk. */
export function chunkOptionsFor(kind: NormalizedDocument['kind']): ChunkOptions {
  switch (kind) {
    case 'code':
      return { targetTokens: 380, maxTokens: 700, overlapTokens: 0 };
    case 'xlsx':
    case 'ods':
    case 'csv':
    case 'tsv':
    case 'json':
    case 'jsonl':
    case 'yaml':
    case 'xml':
      return { targetTokens: 420, maxTokens: 700, overlapTokens: 0 };
    case 'pptx':
    case 'odp':
      return { targetTokens: 320, maxTokens: 600, overlapTokens: 0 };
    default:
      return { targetTokens: 320, maxTokens: 600, overlapTokens: 40 };
  }
}

export function renderBlock(block: DocumentBlock): string {
  switch (block.type) {
    case 'heading':
      return `${'#'.repeat(Math.min(block.level, 6))} ${block.text}`;
    case 'paragraph':
      return block.text;
    case 'list':
      return block.items.map((item, i) => `${block.ordered ? `${i + 1}.` : '-'} ${item}`).join('\n');
    case 'table':
      return renderTable(block.columns, block.rows, block.caption);
    case 'code':
      return block.text;
    case 'image':
      return `[image${block.name ? `: ${block.name}` : ''}${block.caption ? ` — ${block.caption}` : ''}]`;
    case 'footnote':
      return `[footnote${block.label ? ` ${block.label}` : ''}] ${block.text}`;
    case 'caption':
      return `[caption] ${block.text}`;
    case 'notes':
      return `[speaker notes] ${block.text}`;
  }
}

export function renderTable(columns: string[], rows: string[][], caption?: string): string {
  const line = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ')} |`;
  return [...(caption ? [`Table: ${caption}`] : []), line(columns), ...rows.map(line)].join('\n');
}

/** The part of a locator that must not change inside one chunk. */
function placeKey(l: SourceLocator): string {
  return `${l.page ?? ''}|${l.slide ?? ''}|${l.sheet ?? ''}|${(l.section ?? []).join('›')}`;
}

function mergeLocators(a: SourceLocator, b: SourceLocator): SourceLocator {
  const out: SourceLocator = { ...a };
  if (a.lineStart !== undefined && b.lineEnd !== undefined) out.lineEnd = Math.max(a.lineEnd ?? a.lineStart, b.lineEnd);
  if (a.cells && b.cells) out.cells = spanCells(a.cells, b.cells);
  if (a.path && b.path && a.path !== b.path) out.path = `${a.path.split(' … ')[0]} … ${b.path.split(' … ').pop()}`;
  return out;
}

/** Bounding range of two A1 ranges. */
function spanCells(a: string, b: string): string {
  const parse = (ref: string) => {
    const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(ref);
    return m ? { c1: m[1]!, r1: Number(m[2]), c2: m[3] ?? m[1]!, r2: Number(m[4] ?? m[2]) } : undefined;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return a;
  const colMin = (p: string, q: string) => (p.length !== q.length ? (p.length < q.length ? p : q) : p < q ? p : q);
  const colMax = (p: string, q: string) => (p.length !== q.length ? (p.length > q.length ? p : q) : p > q ? p : q);
  return `${colMin(x.c1, y.c1)}${Math.min(x.r1, y.r1)}:${colMax(x.c2, y.c2)}${Math.max(x.r2, y.r2)}`;
}

/** Splits a table that is too large into row groups, each repeating the header and carrying its own cell range. */
function splitTable(block: Extract<DocumentBlock, { type: 'table' }>, max: number): Array<{ text: string; locator: SourceLocator }> {
  const header = renderTable(block.columns, [], block.caption);
  const headerTokens = estimateTokens(header);
  const out: Array<{ text: string; locator: SourceLocator }> = [];
  const range = block.locator.cells ? /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(block.locator.cells) : null;
  let rows: string[][] = [];
  let tokens = headerTokens;
  let first = 0;
  const flush = (endExclusive: number) => {
    if (!rows.length) return;
    const locator: SourceLocator = { ...block.locator };
    // Row 0 of the block's data sits one line below the header line of the range.
    if (range) locator.cells = `${range[1]}${Number(range[2]) + 1 + first}:${range[3]}${Number(range[2]) + endExclusive}`;
    out.push({ text: renderTable(block.columns, rows, block.caption), locator });
    rows = [];
    tokens = headerTokens;
    first = endExclusive;
  };
  block.rows.forEach((row, i) => {
    const t = estimateTokens(row.join(' | ')) + 2;
    if (rows.length && tokens + t > max) flush(i);
    rows.push(row);
    tokens += t;
  });
  flush(block.rows.length);
  return out.length ? out : [{ text: header, locator: block.locator }];
}

/** Splits long text on line (code) or sentence (prose) boundaries. */
function splitText(text: string, max: number, byLine: boolean, locator: SourceLocator): Array<{ text: string; locator: SourceLocator }> {
  const units = byLine ? text.split('\n') : text.split(/(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"„«(])/u);
  const out: Array<{ text: string; locator: SourceLocator }> = [];
  let buffer: string[] = [];
  let tokens = 0;
  let startUnit = 0;
  const flush = (endUnit: number) => {
    if (!buffer.length) return;
    const loc: SourceLocator = { ...locator };
    if (byLine && locator.lineStart !== undefined) {
      loc.lineStart = locator.lineStart + startUnit;
      loc.lineEnd = locator.lineStart + endUnit - 1;
    }
    out.push({ text: buffer.join(byLine ? '\n' : ' '), locator: loc });
    buffer = [];
    tokens = 0;
    startUnit = endUnit;
  };
  units.forEach((unit, i) => {
    let piece = unit;
    // A single unit longer than the limit (a minified line, a wall of text) is cut hard.
    while (estimateTokens(piece) > max) {
      flush(i);
      const cut = Math.max(200, Math.floor((piece.length * max) / estimateTokens(piece)));
      out.push({ text: piece.slice(0, cut), locator: byLine && locator.lineStart !== undefined ? { ...locator, lineStart: locator.lineStart + i, lineEnd: locator.lineStart + i } : { ...locator } });
      piece = piece.slice(cut);
      startUnit = i;
    }
    const t = estimateTokens(piece) + 1;
    if (buffer.length && tokens + t > max) flush(i);
    buffer.push(piece);
    tokens += t;
  });
  flush(units.length);
  return out;
}

export function chunkDocument(document: NormalizedDocument, options: ChunkOptions = chunkOptionsFor(document.kind)): Chunk[] {
  const chunks: Chunk[] = [];
  const sectionStart = new Map<string, number>();
  const sheetLike = document.kind === 'xlsx' || document.kind === 'ods' || document.kind === 'csv' || document.kind === 'tsv';
  const slideLike = document.kind === 'pptx' || document.kind === 'odp';

  let parts: string[] = [];
  let tokens = 0;
  let locator: SourceLocator | undefined;
  let key = '';
  let kind: Chunk['kind'] = 'text';
  let lastProse = '';

  const push = (text: string, loc: SourceLocator, k: Chunk['kind']) => {
    const body = text.trim();
    if (!body) return;
    const heading = (loc.section ?? []).join(' › ');
    const sectionKey = `${loc.sheet ?? ''}|${loc.slide ?? ''}|${heading}`;
    const seq = chunks.length;
    const parent = sectionStart.get(sectionKey);
    if (parent === undefined) sectionStart.set(sectionKey, seq);
    chunks.push({ seq, ...(parent !== undefined ? { parentSeq: parent } : {}), kind: k, heading, text: body, tokens: estimateTokens(body), locator: loc });
  };
  const flush = () => {
    if (parts.length && locator) {
      const text = parts.join('\n\n');
      push(text, locator, kind);
      if (kind === 'text') lastProse = text;
    }
    parts = [];
    tokens = 0;
    locator = undefined;
  };

  for (const block of document.blocks) {
    const isTable = block.type === 'table';
    const isCode = block.type === 'code';
    const text = renderBlock(block);
    const t = estimateTokens(text);
    const blockKey = placeKey(block.locator);
    const blockKind: Chunk['kind'] = isTable ? (sheetLike ? 'sheet' : 'table') : isCode ? (document.kind === 'code' ? 'code' : document.kind === 'json' || document.kind === 'jsonl' || document.kind === 'yaml' || document.kind === 'xml' ? 'data' : 'code') : slideLike ? 'slide' : 'text';

    // Tables and code are units of their own: never glued to prose, never cut in the middle when they fit.
    if (isTable || isCode) {
      flush();
      if (t <= options.maxTokens) push(text, block.locator, blockKind);
      else if (block.type === 'table') for (const piece of splitTable(block, options.targetTokens)) push(piece.text, piece.locator, blockKind);
      else for (const piece of splitText(text, options.targetTokens, true, block.locator)) push(piece.text, piece.locator, blockKind);
      continue;
    }

    // A heading opens a new chunk and stays attached to what follows it.
    if (block.type === 'heading') {
      flush();
      key = placeKey({ ...block.locator, section: [...(block.locator.section ?? []), block.text] });
      parts = [text];
      tokens = t;
      locator = { ...block.locator, section: [...(block.locator.section ?? []), block.text] };
      kind = blockKind;
      continue;
    }

    if (t > options.maxTokens) {
      flush();
      for (const piece of splitText(text, options.targetTokens, false, block.locator)) push(piece.text, piece.locator, blockKind);
      continue;
    }

    const samePlace = locator !== undefined && blockKey === key;
    if (!samePlace || tokens + t > options.targetTokens) {
      const hadHeadingOnly = samePlace && parts.length === 1 && parts[0]!.startsWith('#');
      if (!hadHeadingOnly) {
        const continues = samePlace && kind === 'text' && blockKind === 'text';
        flush();
        // Controlled overlap: only for prose that continues inside the same section.
        if (continues && options.overlapTokens > 0 && lastProse) {
          const tail = tailOf(lastProse, options.overlapTokens);
          if (tail) {
            parts = [`… ${tail}`];
            tokens = estimateTokens(tail);
          }
        }
      }
    }
    if (!locator) {
      locator = { ...block.locator };
      key = blockKey;
      kind = blockKind;
    } else locator = mergeLocators(locator, block.locator);
    parts.push(text);
    tokens += t;
  }
  flush();
  return chunks;
}

function tailOf(text: string, tokens: number): string {
  const sentences = text.split(/(?<=[.!?…])\s+/);
  let out = '';
  for (let i = sentences.length - 1; i >= 0; i--) {
    const next = out ? `${sentences[i]} ${out}` : sentences[i]!;
    if (estimateTokens(next) > tokens) break;
    out = next;
  }
  return out.startsWith('#') ? '' : out;
}
