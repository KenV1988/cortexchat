/**
 * The normalized document model. Every parser — PDF, Word, spreadsheet,
 * slides, web page, source file, image — produces this shape, so chunking,
 * retrieval and citations never look at a file format.
 *
 * Everything in it came out of a file or a web page and is therefore
 * untrusted data: it is shown, searched and quoted, never obeyed.
 */

/** Where a piece of content sits in its source. Only what the parser actually knows is set — nothing is invented. */
export interface SourceLocator {
  /** 1-based page of a paged document (PDF, OCR'd scan). */
  page?: number;
  /** 1-based slide number. */
  slide?: number;
  /** Worksheet name. */
  sheet?: string;
  /** Cell range in A1 notation, e.g. "B4:F18". */
  cells?: string;
  /** 1-based first and last line of a text or source file. */
  lineStart?: number;
  lineEnd?: number;
  /** Headings above this content, outermost first. */
  section?: string[];
  /** Ordinal of the block inside the document (always set by the chunker). */
  block?: number;
  /** JSON pointer or XML path for structured data. */
  path?: string;
}

export type DocumentBlock =
  | { type: 'heading'; level: number; text: string; locator: SourceLocator }
  | { type: 'paragraph'; text: string; locator: SourceLocator }
  | { type: 'list'; ordered: boolean; items: string[]; locator: SourceLocator }
  | { type: 'table'; columns: string[]; rows: string[][]; caption?: string; locator: SourceLocator }
  | { type: 'code'; language?: string; text: string; locator: SourceLocator }
  | { type: 'image'; name?: string; caption?: string; locator: SourceLocator }
  | { type: 'footnote'; label?: string; text: string; locator: SourceLocator }
  | { type: 'caption'; text: string; locator: SourceLocator }
  | { type: 'notes'; text: string; locator: SourceLocator };

export interface DocumentLink {
  text: string;
  /** Kept as text. Never fetched automatically. */
  url: string;
  locator: SourceLocator;
}

/** A sheet or a CSV as typed data, for deterministic analysis. */
export interface DataTable {
  name: string;
  columns: string[];
  /** Cell values as read: numbers stay numbers, dates are ISO strings, empty cells are null. */
  rows: Array<Array<string | number | boolean | null>>;
  /** A1 reference of the top-left header cell, when the source is a spreadsheet. */
  origin?: string;
  /** Formulas by A1 reference (text of the formula; the stored value is in `rows`). */
  formulas?: Record<string, string>;
  /** True when rows were left out because of the size limit. */
  truncated?: boolean;
}

export type DocumentKind =
  | 'pdf' | 'docx' | 'odt' | 'rtf' | 'text' | 'markdown' | 'html'
  | 'xlsx' | 'ods' | 'csv' | 'tsv'
  | 'pptx' | 'odp'
  | 'json' | 'jsonl' | 'xml' | 'yaml'
  | 'code' | 'image' | 'web';

export interface DocumentMetadata {
  title?: string;
  author?: string;
  /** ISO 8601, as stated by the file or page. */
  createdAt?: string;
  modifiedAt?: string;
  /** For a web page: the date the page says it was published. */
  publishedAt?: string;
  language?: string;
  pageCount?: number;
  slideCount?: number;
  sheetNames?: string[];
  /** Programming language of a source file. */
  codeLanguage?: string;
  /** Image size in pixels. */
  width?: number;
  height?: number;
}

export interface NormalizedDocument {
  kind: DocumentKind;
  metadata: DocumentMetadata;
  blocks: DocumentBlock[];
  links: DocumentLink[];
  tables: DataTable[];
  /** Things the parser could not do or left out (macros ignored, pages without text, rows cut…). Shown to the user. */
  warnings: string[];
  /** Pages (1-based) whose text came from OCR, with the engine's mean confidence 0–100 when it reports one. */
  ocr?: Array<{ page: number; confidence?: number }>;
}

/** Human-readable source location: "page 12", "sheet Revenue, cells B4:F18", "slide 8", "lines 120–148", "section 3 › Scope". */
export function describeLocator(locator: SourceLocator): string {
  const parts: string[] = [];
  if (locator.page !== undefined) parts.push(`page ${locator.page}`);
  if (locator.slide !== undefined) parts.push(`slide ${locator.slide}`);
  if (locator.sheet !== undefined) parts.push(`sheet ${locator.sheet}${locator.cells ? `, cells ${locator.cells}` : ''}`);
  else if (locator.cells) parts.push(`cells ${locator.cells}`);
  if (locator.lineStart !== undefined) parts.push(locator.lineEnd !== undefined && locator.lineEnd !== locator.lineStart ? `lines ${locator.lineStart}–${locator.lineEnd}` : `line ${locator.lineStart}`);
  if (locator.path) parts.push(locator.path);
  if (locator.section?.length) parts.push(`section ${locator.section.join(' › ')}`);
  return parts.join(', ');
}

/** What a citation points at. */
export type CitationKind = 'document' | 'web' | 'memory' | 'message' | 'repository' | 'tool';

/**
 * One piece of evidence placed in a prompt under a marker the application
 * chose. A model can only cite markers that exist; anything else it writes
 * in citation form is removed before display.
 */
export interface EvidenceSource {
  /** The marker number: evidence is shown to the model as [S1], [S2], … */
  n: number;
  kind: CitationKind;
  /** Chunk id, URL, memory id, message id, "path:line" or agent step id. */
  refId: string;
  title: string;
  locator?: SourceLocator;
  /** The text that was supplied (bounded). */
  snippet: string;
  url?: string;
  documentId?: string;
  publishedAt?: string;
  modifiedAt?: string;
  retrievedAt?: string;
}

const MARKER = /\[S(\d{1,3})\]/g;

export interface CitationCheck {
  /** The text with markers that match no supplied source removed. */
  text: string;
  /** Marker numbers used in the text that refer to supplied evidence, in order of first use. */
  cited: number[];
  /** Marker numbers the model wrote that were never supplied. */
  invented: number[];
}

/** Validates the citation markers in a reply against the evidence that was actually supplied. Pure. */
export function checkCitations(text: string, supplied: ReadonlySet<number> | readonly number[]): CitationCheck {
  const known = supplied instanceof Set ? supplied : new Set(supplied as readonly number[]);
  const cited: number[] = [];
  const invented: number[] = [];
  const cleaned = text.replace(MARKER, (whole, digits: string) => {
    const n = Number(digits);
    if (known.has(n)) {
      if (!cited.includes(n)) cited.push(n);
      return whole;
    }
    if (!invented.includes(n)) invented.push(n);
    return '';
  });
  return { text: invented.length ? cleaned.replace(/[ \t]+([.,;:!?])/g, '$1').replace(/[ \t]{2,}/g, ' ') : text, cited, invented };
}
