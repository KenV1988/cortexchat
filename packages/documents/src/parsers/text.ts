import Papa from 'papaparse';
import { parse as parseYaml } from 'yaml';
import { parseHTML } from 'linkedom';
import type { DataTable, NormalizedDocument } from '@cortexchat/core';
import { DocumentError, type DocumentLimits } from '../limits.js';
import { isNode, parseXml, textOf, type XmlNode } from '../xml.js';
import { DocumentBuilder, clean1, emitDataTable } from './builder.js';

// ---------------------------------------------------------------- plain text

export function parsePlainText(text: string, limits: DocumentLimits): NormalizedDocument {
  const b = new DocumentBuilder('text', limits);
  const lines = text.split(/\r\n?|\n/);
  let start = -1;
  let buffer: string[] = [];
  const flush = (end: number) => {
    if (buffer.length) b.paragraph(buffer.join('\n'), { lineStart: start + 1, lineEnd: end });
    buffer = [];
    start = -1;
  };
  for (let i = 0; i < lines.length && !b.truncated; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      flush(i);
      continue;
    }
    if (start < 0) start = i;
    buffer.push(line);
    // Very long runs without a blank line are cut so a location stays precise.
    if (buffer.length >= 60) flush(i + 1);
  }
  flush(lines.length);
  return b.build();
}

// ------------------------------------------------------------------ markdown

export function parseMarkdown(text: string, limits: DocumentLimits): NormalizedDocument {
  const b = new DocumentBuilder('markdown', limits);
  const lines = text.split(/\r\n?|\n/);
  let i = 0;
  // Front matter: read title/author when present, never executed or interpreted further.
  if (lines[0]?.trim() === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0 && end < 200) {
      try {
        const meta = parseYaml(lines.slice(1, end).join('\n'), { maxAliasCount: 20 }) as Record<string, unknown> | null;
        if (meta && typeof meta === 'object') {
          if (typeof meta.title === 'string') b.metadata.title = clean1(meta.title).slice(0, 300);
          if (typeof meta.author === 'string') b.metadata.author = clean1(meta.author).slice(0, 200);
        }
      } catch {
        /* not YAML: treated as text below */
      }
      i = end + 1;
    }
  }
  let para: string[] = [];
  let paraStart = 0;
  const flush = (end: number) => {
    if (para.length) {
      const body = para.join('\n');
      for (const m of body.matchAll(/\[([^\]]{0,200})\]\((\S+?)(?:\s+"[^"]*")?\)/g)) b.link(m[1]!, m[2]!, { lineStart: paraStart + 1, lineEnd: end });
      b.paragraph(body, { lineStart: paraStart + 1, lineEnd: end });
    }
    para = [];
  };
  while (i < lines.length && !b.truncated) {
    const line = lines[i]!;
    const fence = /^\s{0,3}(```+|~~~+)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      flush(i);
      const startLine = i;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s{0,3}${fence[1]![0] === '`' ? '```' : '~~~'}`).test(lines[i]!)) body.push(lines[i++]!);
      b.code(body.join('\n'), { lineStart: startLine + 1, lineEnd: Math.min(i + 1, lines.length) }, fence[2] || undefined);
      i++;
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush(i);
      b.heading(heading[1]!.length, heading[2]!.replace(/[*_`]/g, ''), { lineStart: i + 1, lineEnd: i + 1 });
      if (!b.metadata.title && heading[1]!.length === 1) b.metadata.title = clean1(heading[2]!).slice(0, 300);
      i++;
      continue;
    }
    if (i + 1 < lines.length && /^\s{0,3}(=+|-+)\s*$/.test(lines[i + 1]!) && line.trim() && !para.length && !/^\s*[-*+]\s/.test(line)) {
      b.heading(lines[i + 1]!.trim()[0] === '=' ? 1 : 2, line, { lineStart: i + 1, lineEnd: i + 2 });
      i += 2;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(lines[i + 1]!)) {
      flush(i);
      const startLine = i;
      const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const columns = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      b.table(columns, rows, { lineStart: startLine + 1, lineEnd: i });
      continue;
    }
    const item = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush(i);
      const startLine = i;
      const ordered = /\d/.test(item[2]!);
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(lines[i]!);
        if (m) items.push(m[3]!);
        else if (lines[i]!.trim() && /^\s{2,}/.test(lines[i]!) && items.length) items[items.length - 1] += ` ${lines[i]!.trim()}`;
        else break;
        i++;
      }
      b.list(items, ordered, { lineStart: startLine + 1, lineEnd: i });
      continue;
    }
    if (!line.trim()) {
      flush(i);
      i++;
      continue;
    }
    if (!para.length) paraStart = i;
    para.push(line);
    i++;
  }
  flush(lines.length);
  return b.build();
}

// --------------------------------------------------------------- source code

const DEFINITION = /^(export\s+)?(default\s+)?(async\s+)?(function\*?|class|interface|type|enum|namespace|module|def|func|fn|impl|trait|struct|public|private|protected|internal|static|abstract|final|sub|procedure|CREATE|ALTER|DROP|INSERT|SELECT|WITH|@\w+)\b|^(export\s+)?(const|let|var)\s+[\w$]+\s*(:[^=]+)?=\s*(async\s*)?(\(|function|class|<)|^[\w$.]+\s*=\s*function\b|^\w[\w\s*&<>:,]*\s+\**\w+\s*\([^;]*\)\s*\{?\s*$/i;

/**
 * Source files are cut where top-level definitions begin, so a function or
 * class stays in one piece whenever it fits; every piece carries its exact
 * line range.
 */
export function parseCode(text: string, language: string, limits: DocumentLimits, maxLines = 120): NormalizedDocument {
  const b = new DocumentBuilder('code', limits);
  b.metadata.codeLanguage = language;
  const lines = text.split(/\r\n?|\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const starts: number[] = [0];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line || /^\s/.test(line)) continue; // only column-0 lines can start a top-level unit
    if (!DEFINITION.test(line)) continue;
    // Attach the comment/decorator lines directly above to the definition they describe.
    let at = i;
    while (at - 1 > starts[starts.length - 1]! && /^(\/\/|#|\/\*|\*|--|@|<!--)/.test(lines[at - 1]!.trim()) ) at--;
    if (at > starts[starts.length - 1]!) starts.push(at);
  }
  starts.push(lines.length);
  for (let s = 0; s < starts.length - 1 && !b.truncated; s++) {
    let from = starts[s]!;
    const to = starts[s + 1]!;
    while (from < to) {
      let end = Math.min(to, from + maxLines);
      if (end < to) {
        // Too long for one piece: prefer to break at a blank line in the second half.
        for (let k = end; k > from + Math.floor(maxLines / 2); k--) {
          if (!lines[k - 1]!.trim()) {
            end = k;
            break;
          }
        }
      }
      const body = lines.slice(from, end).join('\n');
      if (body.trim()) b.code(body, { lineStart: from + 1, lineEnd: end }, language);
      from = end;
    }
  }
  return b.build();
}

// ----------------------------------------------------------- CSV / TSV

/** A cell as typed data: plain integers and decimals become numbers, everything else stays text. Leading zeros and long digit strings are identifiers and are kept. */
export function typedCell(raw: string): string | number | boolean | null {
  const v = raw.trim();
  if (v === '') return null;
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v)) return Number(v);
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return raw;
}

export function parseDelimited(text: string, kind: 'csv' | 'tsv', limits: DocumentLimits, name = 'data'): NormalizedDocument {
  const b = new DocumentBuilder(kind, limits);
  const result = Papa.parse<string[]>(text, { delimiter: kind === 'tsv' ? '\t' : '', skipEmptyLines: 'greedy', preview: limits.maxRows + 1 });
  const rows = result.data.filter((r) => Array.isArray(r));
  if (rows.length === 0) throw new DocumentError('the file contains no rows', 'empty');
  if (rows.length > limits.maxRows) b.warn(`Only the first ${limits.maxRows.toLocaleString('en')} rows were read.`);
  const used = rows.slice(0, limits.maxRows);
  let width = Math.max(...used.slice(0, 200).map((r) => r.length));
  if (width > limits.maxColumns) {
    b.warn(`Only the first ${limits.maxColumns} columns were read.`);
    width = limits.maxColumns;
  }
  const header = used[0]!.slice(0, width).map((h, i) => clean1(String(h ?? '')) || `Column ${i + 1}`);
  while (header.length < width) header.push(`Column ${header.length + 1}`);
  const body = used.slice(1).map((r) => Array.from({ length: width }, (_, i) => typedCell(String(r[i] ?? ''))));
  if (result.errors.length) b.warn(`${result.errors.length} row(s) did not match the expected format (first: ${result.errors[0]!.message}).`);
  const table: DataTable = { name, columns: header, rows: body.slice(0, limits.maxDataRows), origin: 'A1', ...(body.length > limits.maxDataRows || rows.length > limits.maxRows ? { truncated: true } : {}) };
  // Search sees every row that was read; analysis sees the typed table (bounded).
  emitDataTable(b, { ...table, rows: body }, { firstRow: 1, firstCol: 0 });
  b.tables.length = 0;
  b.data(table);
  if (body.length > limits.maxDataRows) b.warn(`Calculations use the first ${limits.maxDataRows.toLocaleString('en')} data rows.`);
  return b.build();
}

// ----------------------------------------------------- JSON / JSONL / YAML

function depthOf(value: unknown, max: number, depth = 0): void {
  if (depth > max) throw new DocumentError('the data is nested more deeply than allowed', 'too_deep');
  if (value && typeof value === 'object') for (const v of Array.isArray(value) ? value : Object.values(value as object)) depthOf(v, max, depth + 1);
}

function uniformObjects(items: unknown[]): string[] | undefined {
  if (items.length < 2) return undefined;
  const keys: string[] = [];
  for (const item of items.slice(0, 500)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    for (const k of Object.keys(item)) if (!keys.includes(k)) keys.push(k);
    if (keys.length > 200) return undefined;
  }
  return keys.length ? keys : undefined;
}

function scalar(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return value;
  return JSON.stringify(value).slice(0, 500);
}

function emitStructured(b: DocumentBuilder, value: unknown, limits: DocumentLimits, render: (v: unknown) => string, language: string, name: string): void {
  depthOf(value, limits.maxDepth);
  const emitArray = (items: unknown[], pointer: string) => {
    const keys = uniformObjects(items);
    if (keys) {
      const rows = items.slice(0, limits.maxRows).map((it) => keys.map((k) => scalar((it as Record<string, unknown>)[k])));
      if (items.length > limits.maxRows) b.warn(`Only the first ${limits.maxRows.toLocaleString('en')} records were read.`);
      b.data({ name: pointer || name, columns: keys, rows: rows.slice(0, limits.maxDataRows), ...(rows.length > limits.maxDataRows ? { truncated: true } : {}) });
    }
    const per = 20;
    for (let i = 0; i < items.length && !b.truncated; i += per) {
      const slice = items.slice(i, i + per);
      b.code(slice.map((it) => render(it)).join('\n'), { path: `${pointer}/${i}${slice.length > 1 ? `–${i + slice.length - 1}` : ''}` }, language);
    }
  };
  if (Array.isArray(value)) return emitArray(value, '');
  if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (b.truncated) break;
      const pointer = `/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
      if (Array.isArray(v) && v.length > 20) emitArray(v, pointer);
      else b.code(render({ [key]: v }), { path: pointer }, language);
    }
    return;
  }
  b.code(render(value), { path: '/' }, language);
}

export function parseJson(text: string, limits: DocumentLimits, name = 'data'): NormalizedDocument {
  const b = new DocumentBuilder('json', limits);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new DocumentError(`the file is not valid JSON (${error instanceof Error ? error.message.slice(0, 120) : 'parse error'})`, 'malformed');
  }
  emitStructured(b, value, limits, (v) => JSON.stringify(v, null, 1), 'json', name);
  return b.build();
}

export function parseJsonLines(text: string, limits: DocumentLimits, name = 'data'): NormalizedDocument {
  const b = new DocumentBuilder('jsonl', limits);
  const lines = text.split(/\r\n?|\n/);
  const items: unknown[] = [];
  const lineOf: number[] = [];
  let bad = 0;
  for (let i = 0; i < lines.length && items.length < limits.maxRows; i++) {
    if (!lines[i]!.trim()) continue;
    try {
      const v = JSON.parse(lines[i]!) as unknown;
      depthOf(v, limits.maxDepth);
      items.push(v);
      lineOf.push(i + 1);
    } catch (error) {
      if (error instanceof DocumentError) throw error;
      bad++;
    }
  }
  if (!items.length) throw new DocumentError('no line of the file is valid JSON', 'malformed');
  if (bad) b.warn(`${bad} line(s) are not valid JSON and were skipped.`);
  const keys = uniformObjects(items);
  if (keys) b.data({ name, columns: keys, rows: items.slice(0, limits.maxDataRows).map((it) => keys.map((k) => scalar((it as Record<string, unknown>)[k]))), ...(items.length > limits.maxDataRows ? { truncated: true } : {}) });
  const per = 20;
  for (let i = 0; i < items.length && !b.truncated; i += per) {
    const slice = items.slice(i, i + per);
    b.code(slice.map((it) => JSON.stringify(it)).join('\n'), { lineStart: lineOf[i]!, lineEnd: lineOf[i + slice.length - 1]! }, 'json');
  }
  return b.build();
}

export function parseYamlDocument(text: string, limits: DocumentLimits, name = 'data'): NormalizedDocument {
  const b = new DocumentBuilder('yaml', limits);
  let value: unknown;
  try {
    // maxAliasCount bounds alias expansion ("billion laughs" in YAML); custom tags are not constructed.
    value = parseYaml(text, { maxAliasCount: 50, schema: 'core' });
  } catch (error) {
    throw new DocumentError(`the file is not valid YAML (${error instanceof Error ? error.message.split('\n')[0]!.slice(0, 120) : 'parse error'})`, 'malformed');
  }
  emitStructured(b, value, limits, (v) => JSON.stringify(v, null, 1), 'json', name);
  return b.build();
}

// ----------------------------------------------------------------------- XML

export function parseXmlDocument(text: string, limits: DocumentLimits): NormalizedDocument {
  const b = new DocumentBuilder('xml', limits);
  const roots = parseXml(text, limits.maxDepth);
  const root = roots[0];
  if (!root) throw new DocumentError('the file contains no XML element', 'empty');
  const render = (node: XmlNode, indent: number): string => {
    const pad = ' '.repeat(Math.min(indent, 12));
    const attrs = Object.entries(node.attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
    const kids = node.children.filter(isNode);
    const own = node.children.filter((c): c is string => typeof c === 'string').join('').trim();
    if (!kids.length) return `${pad}${node.tag}${attrs}${own ? `: ${own}` : ''}`;
    return [`${pad}${node.tag}${attrs}${own ? `: ${own}` : ''}`, ...kids.map((k) => render(k, indent + 1))].join('\n');
  };
  const kids = root.children.filter(isNode);
  if (!kids.length) {
    b.code(render(root, 0), { path: `/${root.tag}` }, 'xml');
    return b.build();
  }
  const counter = new Map<string, number>();
  let group: string[] = [];
  let groupFrom = '';
  let groupTo = '';
  const flush = () => {
    if (group.length) b.code(group.join('\n'), { path: groupFrom === groupTo ? groupFrom : `${groupFrom} … ${groupTo}` }, 'xml');
    group = [];
  };
  for (const kid of kids) {
    if (b.truncated) break;
    const n = (counter.get(kid.tag) ?? 0) + 1;
    counter.set(kid.tag, n);
    const pointer = `/${root.tag}/${kid.tag}[${n}]`;
    const body = render(kid, 0);
    if (!group.length) groupFrom = pointer;
    groupTo = pointer;
    group.push(body);
    if (group.join('\n').length > 1500 || textOf(kid).length > 1500) flush();
  }
  flush();
  return b.build();
}

// ----------------------------------------------------------------------- RTF

const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'themedata', 'datastore', 'generator', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'filetbl', 'listtable', 'listoverridetable', 'rsidtbl', 'xmlnstbl', 'mmathPr', 'latentstyles', 'datafield', 'fldinst', 'bkmkstart', 'bkmkend', 'shpinst', 'nonshppict', 'panose', 'falt']);

/**
 * Reads the text of an RTF file. Embedded objects, pictures and field
 * instructions are skipped, never opened; only text and paragraph breaks are
 * kept. Formatting, tables and headings are not reconstructed.
 */
export function parseRtf(text: string, limits: DocumentLimits): NormalizedDocument {
  const b = new DocumentBuilder('rtf', limits);
  let out = '';
  const decoder = new TextDecoder('windows-1252');
  const stack: boolean[] = [];
  let skip = false;
  let skippedObjects = 0;
  let ucSkip = 1;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i]!;
    if (ch === '{') {
      stack.push(skip);
      if (stack.length > 2000) throw new DocumentError('the RTF file is nested more deeply than allowed', 'too_deep');
      i++;
      if (text[i] === '\\' && text[i + 1] === '*') {
        skip = true;
        i += 2;
      }
      continue;
    }
    if (ch === '}') {
      skip = stack.pop() ?? false;
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = text[i + 1] ?? '';
      if (next === '\\' || next === '{' || next === '}') {
        if (!skip) out += next;
        i += 2;
        continue;
      }
      if (next === "'") {
        const hex = text.slice(i + 2, i + 4);
        if (!skip && /^[0-9a-fA-F]{2}$/.test(hex)) out += decoder.decode(Uint8Array.of(parseInt(hex, 16)));
        i += 4;
        continue;
      }
      if (next === '~') {
        if (!skip) out += ' ';
        i += 2;
        continue;
      }
      if (next === '\n' || next === '\r') {
        if (!skip) out += '\n';
        i += 2;
        continue;
      }
      const m = /^\\([a-zA-Z]{1,32})(-?\d{1,10})? ?/.exec(text.slice(i, i + 48));
      if (!m) {
        i += 2;
        continue;
      }
      const word = m[1]!;
      const arg = m[2] !== undefined ? Number(m[2]) : undefined;
      i += m[0].length;
      if (RTF_SKIP.has(word)) {
        if (word === 'object' || word === 'pict') skippedObjects++;
        skip = true;
        continue;
      }
      if (skip) continue;
      if (word === 'par' || word === 'line' || word === 'sect' || word === 'page' || word === 'row') out += '\n';
      else if (word === 'tab' || word === 'cell') out += '\t';
      else if (word === 'uc' && arg !== undefined) ucSkip = Math.max(0, Math.min(arg, 4));
      else if (word === 'u' && arg !== undefined) {
        out += String.fromCharCode(arg < 0 ? arg + 65536 : arg);
        // Skip the fallback characters that follow a \u escape.
        for (let k = 0; k < ucSkip && i < n; k++) {
          if (text[i] === '\\' && text[i + 1] === "'") i += 4;
          else if (text[i] !== '\\' && text[i] !== '{' && text[i] !== '}') i++;
        }
      } else if (word === 'emdash') out += '—';
      else if (word === 'endash') out += '–';
      else if (word === 'bullet') out += '•';
      else if (word === 'lquote' || word === 'rquote') out += "'";
      else if (word === 'ldblquote' || word === 'rdblquote') out += '"';
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (!skip) out += ch;
    i++;
    if (out.length > limits.maxTextChars) break;
  }
  if (skippedObjects) b.warn(`${skippedObjects} embedded object(s) or picture(s) were skipped; embedded content is never opened.`);
  b.warn('RTF: text only. Headings, tables and page numbers are not reconstructed.');
  for (const para of out.split(/\n+/)) b.paragraph(para.replace(/\t/g, ' '));
  if (!b.blocks.length) throw new DocumentError('no text could be read from the RTF file', 'empty');
  return b.build();
}

// ---------------------------------------------------------------------- HTML

const DROP = 'script,style,noscript,template,iframe,object,embed,applet,svg,canvas,form,input,button,select,textarea,link,meta,base,nav';

/**
 * A stored HTML file as structure: headings, paragraphs, lists, tables,
 * preformatted text. Scripts are removed before anything is read and are
 * never executed; no image, stylesheet or other resource is fetched.
 */
export function parseHtml(html: string, limits: DocumentLimits): NormalizedDocument {
  const b = new DocumentBuilder('html', limits);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let document: any;
  try {
    document = parseHTML(html).document;
  } catch {
    throw new DocumentError('the HTML file could not be read', 'malformed');
  }
  const title = document.querySelector('title')?.textContent;
  if (title) b.metadata.title = clean1(title).slice(0, 300);
  const meta = (name: string): string | undefined => {
    const el = document.querySelector(`meta[name="${name}"],meta[property="${name}"]`);
    const value = el?.getAttribute('content');
    return value ? clean1(value).slice(0, 300) : undefined;
  };
  const author = meta('author');
  if (author) b.metadata.author = author;
  const lang = document.documentElement?.getAttribute?.('lang');
  if (lang) b.metadata.language = String(lang).slice(0, 20);
  let removed = 0;
  for (const el of [...document.querySelectorAll(DROP)]) {
    if (el.tagName?.toLowerCase() === 'script') removed++;
    el.remove();
  }
  for (const el of [...document.querySelectorAll('[hidden],[aria-hidden="true"]')]) el.remove();
  for (const el of [...document.querySelectorAll('[style]')]) {
    const style = String(el.getAttribute('style') ?? '').replace(/\s+/g, '').toLowerCase();
    if (/display:none|visibility:hidden|font-size:0(px|pt|em|%)?(;|$)|opacity:0(;|$)/.test(style)) el.remove();
  }
  if (removed) b.warn(`${removed} script(s) in the file were removed and not run.`);
  const body = document.body ?? document.documentElement;
  if (!body) return b.build();
  const BLOCKY = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'blockquote', 'figure', 'figcaption', 'li', 'ul', 'ol', 'table', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dl', 'dt', 'dd', 'address', 'details', 'summary', 'tr', 'td', 'th', 'br', 'hr']);
  let inline = '';
  const flush = () => {
    if (inline.trim()) b.paragraph(inline);
    inline = '';
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const walk = (node: any, depth: number): void => {
    if (b.truncated || depth > 200) return;
    if (node.nodeType === 3) {
      inline += node.textContent ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = String(node.tagName ?? '').toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      flush();
      b.heading(Number(tag[1]), node.textContent ?? '');
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      flush();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const items = [...node.children].filter((c: any) => String(c.tagName).toLowerCase() === 'li').map((c: any) => String(c.textContent ?? ''));
      b.list(items, tag === 'ol');
      return;
    }
    if (tag === 'table') {
      flush();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rows: string[][] = [...node.querySelectorAll('tr')].slice(0, 2000).map((tr: any) => [...tr.children].filter((c: any) => /^(td|th)$/i.test(String(c.tagName))).slice(0, limits.maxColumns).map((c: any) => clean1(String(c.textContent ?? ''))));
      const nonEmpty = rows.filter((r) => r.length);
      if (nonEmpty.length) {
        const caption = node.querySelector('caption')?.textContent;
        b.table(nonEmpty[0]!, nonEmpty.slice(1), {}, caption ? String(caption) : undefined);
      }
      return;
    }
    if (tag === 'pre') {
      flush();
      b.code(String(node.textContent ?? ''));
      return;
    }
    if (tag === 'a') {
      const href = node.getAttribute('href');
      if (href) b.link(String(node.textContent ?? ''), String(href));
    }
    if (tag === 'img') {
      const alt = node.getAttribute('alt');
      flush();
      b.image({}, node.getAttribute('src') ? String(node.getAttribute('src')).split(/[?#]/)[0]!.split('/').pop() : undefined, alt ? String(alt) : undefined);
      return;
    }
    if (tag === 'figcaption') {
      flush();
      b.caption(String(node.textContent ?? ''));
      return;
    }
    const blocky = BLOCKY.has(tag);
    if (blocky) flush();
    for (const child of [...node.childNodes]) walk(child, depth + 1);
    if (blocky) flush();
  };
  walk(body, 0);
  flush();
  return b.build();
}
