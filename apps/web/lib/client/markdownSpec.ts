/**
 * Turns Markdown text (a reply, or text the user typed) into the
 * specification a file is generated from. Pure and deterministic: it
 * rearranges what is in the text and adds nothing. No model is involved.
 */

export interface TableBlock {
  type: 'table';
  columns: string[];
  rows: string[][];
}
export type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | TableBlock;

/** Removes inline Markdown so the text reads cleanly in a document. Links keep their address. */
export function plain(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)[^)]*\)/g, '$1 ($2)')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    // Emphasis only: the marks must hug the text, so "2 * 3 * 4" keeps its multiplication signs.
    .replace(/(^|[\s(])([*_])([^*_\s](?:[^*_\n]*[^*_\s])?)\2(?=[\s).,;:!?]|$)/g, '$1$3')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .trim();
}

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const isDivider = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => plain(c.replace(/\\\|/g, '|')));

export function parseMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', text: plain(paragraph.join(' ')) });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      for (i += 1; i < lines.length && !/^\s*```/.test(lines[i]!); i += 1) code.push(lines[i]!);
      if (code.length) blocks.push({ type: 'paragraph', text: code.join('\n') });
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      flush();
      const text = plain(heading[2]!);
      if (text) blocks.push({ type: 'heading', level: Math.min(heading[1]!.length, 3), text: text.slice(0, 500) });
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && isDivider(lines[i + 1]!)) {
      flush();
      const columns = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && isTableRow(lines[i]!); i += 1) rows.push(cells(lines[i]!).slice(0, columns.length));
      i -= 1;
      blocks.push({ type: 'table', columns, rows });
      continue;
    }
    const item = line.match(/^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/);
    if (item) {
      flush();
      const ordered = /\d/.test(item[1]!);
      const items = [plain(item[2]!)];
      for (; i + 1 < lines.length; i += 1) {
        const next = lines[i + 1]!.match(/^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/);
        if (!next) break;
        items.push(plain(next[2]!));
      }
      blocks.push({ type: 'list', ordered, items: items.filter(Boolean) });
      continue;
    }
    if (!line.trim() || /^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      flush();
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return blocks;
}

/** A title for a file made from text: its first heading, else its first words. */
export function titleOf(markdown: string, fallback = 'Document'): string {
  const blocks = parseMarkdown(markdown);
  const heading = blocks.find((b) => b.type === 'heading');
  if (heading && heading.type === 'heading') return heading.text.slice(0, 120);
  const first = blocks.find((b) => b.type === 'paragraph');
  if (first && first.type === 'paragraph') return first.text.split(/\s+/).slice(0, 8).join(' ').slice(0, 120) || fallback;
  return fallback;
}

export function toDocumentSpec(title: string, markdown: string) {
  const blocks = parseMarkdown(markdown).map((b) => {
    if (b.type === 'paragraph') return { type: 'paragraph' as const, text: b.text.slice(0, 20_000) };
    if (b.type === 'list') return { type: 'list' as const, ordered: b.ordered, items: b.items.slice(0, 500).map((t) => t.slice(0, 4000)) };
    if (b.type === 'table') return { type: 'table' as const, columns: b.columns.slice(0, 30).map((c) => c.slice(0, 4000) || ' '), rows: b.rows.slice(0, 2000).map((r) => r.slice(0, 30).map((c) => c.slice(0, 4000))) };
    return b;
  });
  return { kind: 'document' as const, title: title.slice(0, 500) || 'Document', blocks };
}

/** One slide per heading; text under it becomes bullets, a table becomes a table slide. */
export function toPresentationSpec(title: string, markdown: string) {
  type Slide = { layout: 'content'; title: string; bullets: string[] } | { layout: 'table'; title: string; columns: string[]; rows: string[][] };
  const slides: Slide[] = [];
  let current = title;
  let bullets: string[] = [];
  const flush = () => {
    for (let i = 0; i < bullets.length; i += 8) slides.push({ layout: 'content', title: current.slice(0, 500), bullets: bullets.slice(i, i + 8) });
    bullets = [];
  };
  for (const block of parseMarkdown(markdown)) {
    if (block.type === 'heading') {
      flush();
      current = block.text;
    } else if (block.type === 'list') {
      bullets.push(...block.items.map((t) => t.slice(0, 600)));
    } else if (block.type === 'paragraph') {
      // A long paragraph is split at sentence ends so it fits a slide.
      for (const sentence of block.text.split(/(?<=[.!?])\s+/)) if (sentence.trim()) bullets.push(sentence.trim().slice(0, 600));
    } else {
      flush();
      slides.push({ layout: 'table', title: current.slice(0, 500), columns: block.columns.slice(0, 10).map((c) => c || ' '), rows: block.rows.slice(0, 20).map((r) => r.slice(0, 10)) });
    }
  }
  flush();
  return { kind: 'presentation' as const, title: title.slice(0, 500) || 'Presentation', slides };
}

/**
 * "1 234,50", "1,234.50", "€ 40" → a number, when the cell is nothing but a
 * number and can be read in only one way. A cell that could mean two
 * different amounts is NOT converted: "1,234" is 1234 in English and 1.234
 * in Estonian, and "1.234" the other way round, so both stay text exactly
 * as written. A percentage stays text too, because "40 %" is not the number 40.
 */
export function numberOf(cell: string): number | undefined {
  if (cell.includes('%')) return undefined;
  const text = cell.replace(/[\s\u00a0\u202f€$£]/g, '').replace(/^\u2212/, '-');
  if (!/^-?\d[\d.,]*$/.test(text)) return undefined;
  const commas = (text.match(/,/g) ?? []).length;
  const dots = (text.match(/\./g) ?? []).length;
  const grouped = (separator: string) => new RegExp(`^-?\\d{1,3}(\\${separator}\\d{3})+$`).test(text);
  let normal: string;
  if (commas === 0 && dots === 0) normal = text;
  else if (commas > 0 && dots > 0) {
    // Both present: the last one is the decimal mark, the other groups thousands.
    const decimal = text.lastIndexOf(',') > text.lastIndexOf('.') ? ',' : '.';
    const group = decimal === ',' ? '.' : ',';
    if (text.split(decimal).length !== 2) return undefined;
    const whole = text.split(decimal)[0]!;
    if (!new RegExp(`^-?\\d{1,3}(\\${group}\\d{3})+$`).test(whole)) return undefined;
    normal = text.split(group).join('').replace(decimal, '.');
  } else {
    const separator = commas > 0 ? ',' : '.';
    const count = commas + dots;
    if (count > 1) {
      // The same mark several times can only be grouping: 1,234,567.
      if (!grouped(separator)) return undefined;
      normal = text.split(separator).join('');
    } else if (grouped(separator)) {
      return undefined; // one mark and exactly three digits after it: thousands or decimals, cannot be told
    } else normal = text.replace(separator, '.');
  }
  if (normal.endsWith('.') || normal === '-') return undefined;
  const value = Number(normal);
  return Number.isFinite(value) ? value : undefined;
}

/** Every table in the text becomes a sheet. Columns that hold only numbers are typed as numbers and totalled with a real formula. */
export function toSpreadsheetSpec(title: string, markdown: string) {
  const tables = parseMarkdown(markdown).filter((b): b is TableBlock => b.type === 'table');
  if (!tables.length) return undefined;
  const sheets = tables.slice(0, 30).map((table, index) => {
    const numeric = table.columns.map((_, c) => table.rows.length > 0 && table.rows.every((r) => (r[c] ?? '') === '' || numberOf(r[c] ?? '') !== undefined) && table.rows.some((r) => (r[c] ?? '') !== ''));
    const headers = table.columns.map((c, i) => c || `Column ${i + 1}`);
    const unique = headers.map((h, i) => (headers.indexOf(h) === i ? h : `${h} (${i + 1})`));
    const totals = Object.fromEntries(unique.filter((_, i) => numeric[i]).map((h) => [h, 'sum' as const]));
    return {
      name: tables.length === 1 ? 'Data' : `Table ${index + 1}`,
      columns: unique.map((header, i) => ({ header: header.slice(0, 200), type: numeric[i] ? ('number' as const) : ('text' as const) })),
      rows: table.rows.map((r) => unique.map((_, i) => (numeric[i] ? (r[i] ? numberOf(r[i]!)! : null) : (r[i] ?? '')))),
      ...(Object.keys(totals).length ? { totals: { label: 'Total', columns: totals } } : {}),
      filter: true,
    };
  });
  return { kind: 'spreadsheet' as const, title: title.slice(0, 500), sheets };
}

export type SaveFormat = 'docx' | 'pdf' | 'pptx' | 'xlsx' | 'md' | 'txt' | 'html';

export const SAVE_FORMATS: Array<{ id: SaveFormat; label: string }> = [
  { id: 'docx', label: 'Word (.docx)' },
  { id: 'pdf', label: 'PDF' },
  { id: 'pptx', label: 'PowerPoint (.pptx)' },
  { id: 'xlsx', label: 'Excel (.xlsx) — tables only' },
  { id: 'md', label: 'Markdown' },
  { id: 'txt', label: 'Plain text' },
  { id: 'html', label: 'HTML' },
];

/** The request body for POST /api/artifacts, or the reason the text cannot become that kind of file. */
export function artifactRequest(format: SaveFormat, markdown: string, title?: string): { filename: string; format: SaveFormat; spec: Record<string, unknown> } | { error: string } {
  const name = (title ?? titleOf(markdown)).trim() || 'Document';
  const filename = `${name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Document'}.${format}`;
  if (!markdown.trim()) return { error: 'There is no text to make a file from.' };
  if (format === 'xlsx') {
    const spec = toSpreadsheetSpec(name, markdown);
    return spec ? { filename, format, spec } : { error: 'An Excel file needs a table, and this text contains none.' };
  }
  if (format === 'pptx') {
    const spec = toPresentationSpec(name, markdown);
    return spec.slides.length ? { filename, format, spec } : { error: 'There is nothing to put on a slide.' };
  }
  return { filename, format, spec: toDocumentSpec(name, markdown) };
}
