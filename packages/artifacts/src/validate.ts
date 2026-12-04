import { unzipSync } from 'fflate';
import { XMLValidator } from 'fast-xml-parser';
import Papa from 'papaparse';
import type { ArtifactFormat } from './spec.js';

/**
 * Reopens a generated file and checks it — with readers that share no code
 * with the writers: the ZIP container is unpacked with fflate and each XML
 * part is checked for well-formedness, a PDF is read back with pdf.js.
 * A file that fails here is stored as failed, never offered for download.
 */

export interface ValidationCheck {
  name: string;
  ok: boolean;
  detail: string;
}
export interface ValidationResult {
  ok: boolean;
  checks: ValidationCheck[];
}
export interface ValidationExpectation {
  /** Texts that must be readable in the file. */
  texts?: string[];
  /** Spreadsheet formulas (without "=") that must be present. */
  formulas?: string[];
  sheets?: string[];
  slides?: number;
}

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);
const unescapeXml = (text: string) =>
  text.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Largest unpacked size accepted when reopening one of our own files. */
const MAX_UNPACKED = 400 * 1024 * 1024;

function unzipChecked(bytes: Uint8Array): Record<string, Uint8Array> {
  let total = 0;
  return unzipSync(bytes, {
    filter: (file) => {
      total += file.originalSize;
      if (total > MAX_UNPACKED) throw new Error('the archive unpacks to more than 400 MB');
      return true;
    },
  });
}

const REQUIRED: Record<'docx' | 'xlsx' | 'pptx', string[]> = {
  docx: ['[Content_Types].xml', '_rels/.rels', 'word/document.xml'],
  xlsx: ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml'],
  pptx: ['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slides/slide1.xml'],
};

function textOfParts(files: Record<string, Uint8Array>, pattern: RegExp, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'g');
  const parts: string[] = [];
  for (const name of Object.keys(files).filter((n) => pattern.test(n)).sort()) {
    for (const m of decode(files[name]!).matchAll(re)) parts.push(unescapeXml(m[1]!));
    parts.push('\n');
  }
  return parts.join(' ');
}

function expectTexts(checks: ValidationCheck[], haystack: string, texts: readonly string[] | undefined): void {
  if (!texts?.length) return;
  const flat = squash(haystack);
  const compact = flat.replace(/\s/g, '');
  const missing = texts.filter((t) => !flat.includes(squash(t)) && !compact.includes(t.replace(/\s/g, '')));
  checks.push({ name: 'expected text', ok: missing.length === 0, detail: missing.length ? `not found: ${missing.map((t) => JSON.stringify(t.slice(0, 40))).join(', ')}` : `${texts.length} text(s) found` });
}

function validateOoxml(format: 'docx' | 'xlsx' | 'pptx', bytes: Uint8Array, expect: ValidationExpectation): ValidationCheck[] {
  const checks: ValidationCheck[] = [];
  let files: Record<string, Uint8Array>;
  try {
    files = unzipChecked(bytes);
    checks.push({ name: 'container', ok: true, detail: `ZIP with ${Object.keys(files).length} parts` });
  } catch (error) {
    return [{ name: 'container', ok: false, detail: `not a readable ZIP: ${error instanceof Error ? error.message : String(error)}` }];
  }
  const names = Object.keys(files);
  const missing = REQUIRED[format].filter((n) => !files[n]);
  checks.push({ name: 'required parts', ok: missing.length === 0, detail: missing.length ? `missing: ${missing.join(', ')}` : 'all present' });

  const broken: string[] = [];
  for (const name of names.filter((n) => /\.(xml|rels)$/i.test(n))) {
    const result = XMLValidator.validate(decode(files[name]!));
    if (result !== true) broken.push(`${name}: ${result.err.msg}`);
  }
  checks.push({ name: 'well-formed XML', ok: broken.length === 0, detail: broken.length ? broken.slice(0, 3).join('; ') : 'every XML part parses' });

  const active = names.filter((n) => /vbaProject|\.bin$|activeX|oleObject|embeddings\//i.test(n));
  const contentTypes = files['[Content_Types].xml'] ? decode(files['[Content_Types].xml']) : '';
  const macroType = /macroEnabled|vbaProject/i.test(contentTypes);
  checks.push({ name: 'no macros or embedded objects', ok: active.length === 0 && !macroType, detail: active.length || macroType ? `found: ${[...active, ...(macroType ? ['macro content type'] : [])].join(', ')}` : 'none' });

  const external = names.filter((n) => n.endsWith('.rels') && /TargetMode\s*=\s*"External"/i.test(decode(files[n]!)));
  checks.push({ name: 'no external references', ok: external.length === 0, detail: external.length ? `in ${external.join(', ')}` : 'none' });

  if (format === 'docx') {
    expectTexts(checks, textOfParts(files, /^word\/(document|header\d*|footer\d*)\.xml$/, 'w:t'), expect.texts);
  } else if (format === 'xlsx') {
    const workbook = files['xl/workbook.xml'] ? decode(files['xl/workbook.xml']) : '';
    const sheetNames = [...workbook.matchAll(/<sheet\s[^>]*name="([^"]*)"/g)].map((m) => unescapeXml(m[1]!));
    if (expect.sheets) {
      const absent = expect.sheets.filter((s) => !sheetNames.includes(s));
      checks.push({ name: 'sheets', ok: absent.length === 0, detail: absent.length ? `missing: ${absent.join(', ')} (found ${sheetNames.join(', ')})` : sheetNames.join(', ') });
    }
    const sheetXml = names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).map((n) => decode(files[n]!));
    const formulas = sheetXml.flatMap((x) => [...x.matchAll(/<f(?:\s[^>]*)?>([^<]*)<\/f>/g)].map((m) => unescapeXml(m[1]!)));
    if (expect.formulas) {
      const absent = expect.formulas.filter((f) => !formulas.includes(f.replace(/^=/, '')));
      checks.push({ name: 'formulas', ok: absent.length === 0, detail: absent.length ? `missing: ${absent.join(', ')}` : `${expect.formulas.length} formula(s) present` });
    }
    const dangerous = formulas.filter((f) => /\b(WEBSERVICE|HYPERLINK|CALL|REGISTER|EXEC|RTD|DDE)\s*\(|\||\[/i.test(f.replace(/"[^"]*"/g, '')));
    checks.push({ name: 'no unsafe formulas', ok: dangerous.length === 0, detail: dangerous.length ? dangerous.slice(0, 3).join('; ') : `${formulas.length} formula(s) checked` });
    const shared = files['xl/sharedStrings.xml'] ? { 'xl/sharedStrings.xml': files['xl/sharedStrings.xml'] } : {};
    expectTexts(checks, `${textOfParts({ ...files, ...shared }, /^xl\/(worksheets\/sheet\d+|sharedStrings)\.xml$/, 't')} ${sheetXml.flatMap((x) => [...x.matchAll(/<v>([^<]*)<\/v>/g)].map((m) => m[1]!)).join(' ')}`, expect.texts);
  } else {
    const slides = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    if (expect.slides !== undefined) checks.push({ name: 'slides', ok: slides.length === expect.slides, detail: `${slides.length} slide(s), expected ${expect.slides}` });
    expectTexts(checks, textOfParts(files, /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/, 'a:t'), expect.texts);
  }
  return checks;
}

/** Text of every page of a PDF, read with pdf.js. */
export async function readPdfText(bytes: Uint8Array): Promise<{ pages: string[] }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      pages.push(content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join(''));
    }
    return { pages };
  } finally {
    await task.destroy();
  }
}

async function validatePdf(bytes: Uint8Array, expect: ValidationExpectation): Promise<ValidationCheck[]> {
  const checks: ValidationCheck[] = [];
  const head = decode(bytes.subarray(0, 8));
  checks.push({ name: 'signature', ok: head.startsWith('%PDF-'), detail: head.startsWith('%PDF-') ? head.trim() : 'does not start with %PDF-' });
  const raw = Buffer.from(bytes).toString('latin1');
  const active = ['/JavaScript', '/JS ', '/Launch', '/EmbeddedFile', '/OpenAction', '/AA '].filter((k) => raw.includes(k));
  checks.push({ name: 'no active content', ok: active.length === 0, detail: active.length ? `found ${active.join(', ')}` : 'no scripts, launch actions or attachments' });
  try {
    const { pages } = await readPdfText(bytes);
    const text = pages.join('\n');
    checks.push({ name: 'opens', ok: pages.length > 0, detail: `${pages.length} page(s)` });
    checks.push({ name: 'selectable text', ok: squash(text).length > 0, detail: `${squash(text).length} characters of text` });
    expectTexts(checks, text, expect.texts);
  } catch (error) {
    checks.push({ name: 'opens', ok: false, detail: `pdf.js could not read it: ${error instanceof Error ? error.message : String(error)}` });
  }
  return checks;
}

function validateText(format: ArtifactFormat, bytes: Uint8Array, expect: ValidationExpectation): ValidationCheck[] {
  const checks: ValidationCheck[] = [];
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    checks.push({ name: 'encoding', ok: true, detail: 'valid UTF-8' });
  } catch {
    return [{ name: 'encoding', ok: false, detail: 'not valid UTF-8' }];
  }
  if (format === 'json') {
    try {
      JSON.parse(text);
      checks.push({ name: 'parses', ok: true, detail: 'valid JSON' });
    } catch (error) {
      checks.push({ name: 'parses', ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  } else if (format === 'csv') {
    const parsed = Papa.parse<string[]>(text.replace(/^﻿/, ''), { skipEmptyLines: true });
    const fatal = parsed.errors.filter((e) => e.type === 'Quotes');
    const widths = new Set(parsed.data.map((r) => r.length));
    checks.push({ name: 'parses', ok: fatal.length === 0, detail: fatal.length ? fatal[0]!.message : `${parsed.data.length} row(s)` });
    checks.push({ name: 'consistent columns', ok: widths.size <= 1, detail: widths.size <= 1 ? `${[...widths][0] ?? 0} column(s)` : `rows have ${[...widths].join(' / ')} columns` });
    const live = parsed.data.flat().filter((c) => /^[=+\-@]/.test(c) && /[A-Za-z(|!]/.test(c) && !/^-?[\d.,\s]+$/.test(c));
    checks.push({ name: 'no formula cells', ok: live.length === 0, detail: live.length ? `cells a spreadsheet would run: ${live.slice(0, 3).join(', ')}` : 'none' });
  } else if (format === 'html' || format === 'svg') {
    const active = /<\s*script|\son[a-z]+\s*=|<\s*iframe|<\s*object|<\s*embed|javascript:/i.test(text);
    checks.push({ name: 'no active content', ok: !active, detail: active ? 'contains a script, an event handler or a frame' : 'none' });
    const remote = /(src|href)\s*=\s*["']\s*(https?:)?\/\//i.test(text.replace(/<a\s[^>]*>/gi, '')) || /url\(\s*["']?\s*(https?:)?\/\//i.test(text) || /@import/i.test(text);
    checks.push({ name: 'no remote resources', ok: !remote, detail: remote ? 'loads something from another address' : 'none' });
  }
  expectTexts(checks, text, expect.texts);
  return checks;
}

export async function validateArtifact(format: ArtifactFormat, bytes: Uint8Array, expect: ValidationExpectation = {}): Promise<ValidationResult> {
  let checks: ValidationCheck[];
  if (bytes.length === 0) checks = [{ name: 'not empty', ok: false, detail: 'the file is empty' }];
  else if (format === 'docx' || format === 'xlsx' || format === 'pptx') checks = validateOoxml(format, bytes, expect);
  else if (format === 'pdf') checks = await validatePdf(bytes, expect);
  else if (format === 'png') {
    const ok = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    checks = [{ name: 'signature', ok, detail: ok ? 'PNG' : 'not a PNG file' }];
  } else if (format === 'zip') {
    try {
      const files = unzipChecked(bytes);
      const names = Object.keys(files);
      const unsafe = names.filter((n) => n.includes('..') || /^[\\/]|^[A-Za-z]:|\\/.test(n) || n.includes('/'));
      checks = [
        { name: 'container', ok: names.length > 0, detail: `${names.length} file(s)` },
        { name: 'flat, safe names', ok: unsafe.length === 0, detail: unsafe.length ? unsafe.slice(0, 3).join(', ') : 'all entries are plain file names' },
      ];
    } catch (error) {
      checks = [{ name: 'container', ok: false, detail: error instanceof Error ? error.message : String(error) }];
    }
  } else checks = validateText(format, bytes, expect);
  return { ok: checks.every((c) => c.ok), checks };
}
