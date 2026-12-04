import type { NormalizedDocument } from '@cortexchat/core';
import { decodeText, type DetectedType } from './detect.js';
import { DocumentError, type DocumentLimits } from './limits.js';
import { parseDocx, parseOdp, parseOds, parseOdt, parsePptx, parseXlsx } from './parsers/office.js';
import { parsePdf, type PageImage } from './parsers/pdf.js';
import { parseCode, parseDelimited, parseHtml, parseJson, parseJsonLines, parseMarkdown, parsePlainText, parseRtf, parseXmlDocument, parseYamlDocument } from './parsers/text.js';

export interface ParseOutput {
  document: NormalizedDocument;
  /** PDF pages without a text layer, and their rendered images for OCR. */
  scannedPages: number[];
  pageImages: PageImage[];
  renderUnavailable?: string;
}

function textOf(bytes: Uint8Array): string {
  const text = decodeText(bytes);
  if (text === undefined) throw new DocumentError('the file is not readable text', 'malformed');
  return text;
}

/**
 * Turns the bytes of a detected file into the normalized model. Images are
 * not handled here (they go through `prepareImage`, OCR and, when there is
 * one, a vision model).
 */
export async function parseBytes(bytes: Uint8Array, type: DetectedType, limits: DocumentLimits, options: { name?: string; renderScanned?: boolean; signal?: AbortSignal } = {}): Promise<ParseOutput> {
  const plain = (document: NormalizedDocument): ParseOutput => ({ document, scannedPages: [], pageImages: [] });
  const name = (options.name ?? 'data').replace(/\.[^.]+$/, '').slice(0, 80) || 'data';
  switch (type.kind) {
    case 'pdf': {
      const result = await parsePdf(bytes, limits, { ...(options.renderScanned !== undefined ? { renderScanned: options.renderScanned } : {}), ...(options.signal ? { signal: options.signal } : {}) });
      return { document: result.document, scannedPages: result.scannedPages, pageImages: result.pageImages, ...(result.renderUnavailable ? { renderUnavailable: result.renderUnavailable } : {}) };
    }
    case 'docx':
      return plain(parseDocx(bytes, limits));
    case 'xlsx':
      return plain(parseXlsx(bytes, limits));
    case 'pptx':
      return plain(parsePptx(bytes, limits));
    case 'odt':
      return plain(parseOdt(bytes, limits));
    case 'ods':
      return plain(parseOds(bytes, limits));
    case 'odp':
      return plain(parseOdp(bytes, limits));
    case 'rtf':
      return plain(parseRtf(new TextDecoder('latin1').decode(bytes), limits));
    case 'text':
      return plain(parsePlainText(textOf(bytes), limits));
    case 'markdown':
      return plain(parseMarkdown(textOf(bytes), limits));
    case 'html':
      return plain(parseHtml(textOf(bytes), limits));
    case 'csv':
    case 'tsv':
      return plain(parseDelimited(textOf(bytes), type.kind, limits, name));
    case 'json':
      return plain(parseJson(textOf(bytes), limits, name));
    case 'jsonl':
      return plain(parseJsonLines(textOf(bytes), limits, name));
    case 'yaml':
      return plain(parseYamlDocument(textOf(bytes), limits, name));
    case 'xml':
      return plain(parseXmlDocument(textOf(bytes), limits));
    case 'code':
      return plain(parseCode(textOf(bytes), type.detail ?? 'text', limits));
    default:
      throw new DocumentError(`files of type "${type.kind}" are not parsed here`, 'unsupported_type');
  }
}
