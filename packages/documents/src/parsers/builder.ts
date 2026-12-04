import type { DataTable, DocumentBlock, DocumentKind, DocumentLink, DocumentMetadata, NormalizedDocument, SourceLocator } from '@cortexchat/core';
import type { DocumentLimits } from '../limits.js';

/** Collects blocks while keeping track of the headings above them and the total amount of text. */
export class DocumentBuilder {
  readonly blocks: DocumentBlock[] = [];
  readonly links: DocumentLink[] = [];
  readonly tables: DataTable[] = [];
  readonly warnings: string[] = [];
  metadata: DocumentMetadata = {};
  private headings: Array<{ level: number; text: string }> = [];
  private chars = 0;
  private full = false;

  constructor(
    private readonly kind: DocumentKind,
    private readonly limits: DocumentLimits,
  ) {}

  get truncated(): boolean {
    return this.full;
  }

  /** The current heading path, outermost first. */
  section(): string[] | undefined {
    return this.headings.length ? this.headings.map((h) => h.text) : undefined;
  }

  private locator(extra: SourceLocator): SourceLocator {
    const section = extra.section ?? this.section();
    return { ...extra, ...(section ? { section } : {}), block: this.blocks.length };
  }

  private room(text: string): boolean {
    if (this.full) return false;
    this.chars += text.length;
    if (this.chars > this.limits.maxTextChars) {
      this.full = true;
      this.warn(`Only the first ${this.limits.maxTextChars.toLocaleString('en')} characters were read; the rest of the document was left out.`);
      return false;
    }
    return true;
  }

  warn(message: string): void {
    if (!this.warnings.includes(message) && this.warnings.length < 50) this.warnings.push(message);
  }

  heading(level: number, text: string, at: SourceLocator = {}): void {
    const clean = clean1(text);
    if (!clean || !this.room(clean)) return;
    const lvl = Math.max(1, Math.min(6, Math.round(level)));
    while (this.headings.length && this.headings[this.headings.length - 1]!.level >= lvl) this.headings.pop();
    // The heading's own locator carries the headings above it; then it joins the path.
    this.blocks.push({ type: 'heading', level: lvl, text: clean.slice(0, 500), locator: this.locator(at) });
    this.headings.push({ level: lvl, text: clean.slice(0, 120) });
  }

  /** Forgets the heading path (a new page of a slide deck, a new sheet). */
  resetSection(): void {
    this.headings = [];
  }

  paragraph(text: string, at: SourceLocator = {}): void {
    const clean = cleanMulti(text);
    if (!clean || !this.room(clean)) return;
    this.blocks.push({ type: 'paragraph', text: clean, locator: this.locator(at) });
  }

  list(items: string[], ordered: boolean, at: SourceLocator = {}): void {
    const clean = items.map(clean1).filter(Boolean);
    if (!clean.length || !this.room(clean.join('\n'))) return;
    this.blocks.push({ type: 'list', ordered, items: clean, locator: this.locator(at) });
  }

  table(columns: string[], rows: string[][], at: SourceLocator = {}, caption?: string): void {
    if (!columns.length && !rows.length) return;
    const text = [columns.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n');
    if (!this.room(text)) return;
    this.blocks.push({ type: 'table', columns: columns.map(clean1), rows: rows.map((r) => r.map(clean1)), ...(caption ? { caption: clean1(caption) } : {}), locator: this.locator(at) });
  }

  code(text: string, at: SourceLocator = {}, language?: string): void {
    const body = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
    if (!body.trim() || !this.room(body)) return;
    this.blocks.push({ type: 'code', text: body, ...(language ? { language } : {}), locator: this.locator(at) });
  }

  image(at: SourceLocator = {}, name?: string, caption?: string): void {
    this.blocks.push({ type: 'image', ...(name ? { name: clean1(name).slice(0, 200) } : {}), ...(caption ? { caption: clean1(caption).slice(0, 500) } : {}), locator: this.locator(at) });
  }

  footnote(text: string, at: SourceLocator = {}, label?: string): void {
    const clean = cleanMulti(text);
    if (!clean || !this.room(clean)) return;
    this.blocks.push({ type: 'footnote', text: clean, ...(label ? { label } : {}), locator: this.locator(at) });
  }

  caption(text: string, at: SourceLocator = {}): void {
    const clean = clean1(text);
    if (!clean || !this.room(clean)) return;
    this.blocks.push({ type: 'caption', text: clean, locator: this.locator(at) });
  }

  notes(text: string, at: SourceLocator = {}): void {
    const clean = cleanMulti(text);
    if (!clean || !this.room(clean)) return;
    this.blocks.push({ type: 'notes', text: clean, locator: this.locator(at) });
  }

  /** Links are recorded as text. Only http, https and mailto are kept; nothing is ever fetched. */
  link(text: string, url: string, at: SourceLocator = {}): void {
    const target = url.trim();
    if (this.links.length >= 2000 || !/^(https?:\/\/|mailto:)/i.test(target)) return;
    this.links.push({ text: clean1(text).slice(0, 300), url: target.slice(0, 2000), locator: this.locator(at) });
  }

  data(table: DataTable): void {
    if (this.tables.length < this.limits.maxSheets) this.tables.push(table);
  }

  build(): NormalizedDocument {
    return { kind: this.kind, metadata: this.metadata, blocks: this.blocks, links: this.links, tables: this.tables, warnings: this.warnings };
  }
}

/** One line: control characters removed, whitespace collapsed. */
export function clean1(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁤﻿]/g, '').replace(/\s+/g, ' ').trim();
}

/** Several lines: control characters removed, runs of spaces collapsed, line breaks kept. */
export function cleanMulti(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁤﻿]/g, '')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Column letters of a 0-based index: 0 → A, 26 → AA. */
export function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** 0-based column index of column letters: A → 0, AA → 26. */
export function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function cellRange(col0: number, row1: number, col1: number, row2: number): string {
  const a = `${columnName(col0)}${row1}`;
  const b = `${columnName(col1)}${row2}`;
  return a === b ? a : `${a}:${b}`;
}

/** A cell value as text for search and display. */
export function cellText(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(15)));
  return String(value);
}

/**
 * Emits a typed table as table blocks of bounded height, each with its exact
 * cell range, and registers the typed data for analysis.
 */
export function emitDataTable(b: DocumentBuilder, table: DataTable, options: { sheet?: string; firstRow: number; firstCol: number; rowsPerBlock?: number }): void {
  b.data(table);
  const per = options.rowsPerBlock ?? 40;
  const width = table.columns.length;
  if (width === 0) return;
  for (let start = 0; start < table.rows.length || start === 0; start += per) {
    const slice = table.rows.slice(start, start + per);
    const row1 = options.firstRow + 1 + start; // the header sits on firstRow
    const row2 = row1 + Math.max(slice.length, 1) - 1;
    b.table(
      table.columns,
      slice.map((r) => r.map(cellText)),
      { ...(options.sheet !== undefined ? { sheet: options.sheet } : {}), cells: cellRange(options.firstCol, start === 0 ? options.firstRow : row1, options.firstCol + width - 1, slice.length ? row2 : options.firstRow) },
    );
    if (slice.length < per) break;
  }
}
