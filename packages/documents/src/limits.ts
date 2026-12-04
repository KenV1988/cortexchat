/**
 * Every bound the document engine applies. One object, so the values shown
 * in Settings and the documentation are the values enforced.
 */
export interface DocumentLimits {
  /** Largest file accepted, in bytes. */
  maxFileBytes: number;
  /** Largest image accepted, in bytes and in pixels (width × height). */
  maxImageBytes: number;
  maxImagePixels: number;
  /** Longest edge of an image handed to OCR or a vision model. */
  maxImageEdge: number;
  /** Pages read from one PDF; the rest is reported as left out. */
  maxPages: number;
  /** Pages of one PDF that are rendered and sent to OCR. */
  maxOcrPages: number;
  /** Characters of extracted text kept from one document. */
  maxTextChars: number;
  /** ZIP containers (Office, OpenDocument): entries, total uncompressed bytes, and the highest allowed compression ratio of any entry. */
  maxZipEntries: number;
  maxZipBytes: number;
  maxZipRatio: number;
  /** Largest single XML part inside a container. */
  maxXmlBytes: number;
  /** Depth of nested JSON / YAML / XML. */
  maxDepth: number;
  /** Spreadsheet: sheets, rows and columns read per sheet; rows kept as typed data. */
  maxSheets: number;
  maxRows: number;
  maxColumns: number;
  maxDataRows: number;
  /** Slides read from one presentation. */
  maxSlides: number;
  /** Time one document may take to parse, and the memory its parser may use. */
  parseTimeoutMs: number;
  parseMemoryMb: number;
  /** Time OCR may take per page. */
  ocrTimeoutMs: number;
  /** Temporary disk space one parse may fill before it is stopped. */
  maxTempBytes: number;
}

export const DEFAULT_LIMITS: DocumentLimits = {
  maxFileBytes: 50 * 1024 * 1024,
  maxImageBytes: 20 * 1024 * 1024,
  maxImagePixels: 50_000_000,
  maxImageEdge: 2000,
  maxPages: 500,
  maxOcrPages: 30,
  maxTextChars: 4_000_000,
  maxZipEntries: 3000,
  maxZipBytes: 300 * 1024 * 1024,
  maxZipRatio: 200,
  maxXmlBytes: 80 * 1024 * 1024,
  maxDepth: 64,
  maxSheets: 50,
  maxRows: 50_000,
  maxColumns: 200,
  maxDataRows: 5_000,
  maxSlides: 500,
  parseTimeoutMs: 120_000,
  parseMemoryMb: 768,
  ocrTimeoutMs: 120_000,
  maxTempBytes: 256 * 1024 * 1024,
};

/** Smaller machines get smaller bounds; nothing is assumed about the hardware. */
export function limitsForMemory(totalRamGb: number | undefined, base: DocumentLimits = DEFAULT_LIMITS): DocumentLimits {
  if (totalRamGb === undefined || totalRamGb >= 12) return base;
  if (totalRamGb >= 6) return { ...base, maxFileBytes: 30 * 1024 * 1024, maxOcrPages: 15, parseMemoryMb: 512, maxImagePixels: 30_000_000 };
  return { ...base, maxFileBytes: 15 * 1024 * 1024, maxPages: 200, maxOcrPages: 8, parseMemoryMb: 320, maxImagePixels: 16_000_000, maxImageEdge: 1600, maxRows: 20_000 };
}

/** A refusal or failure with a reason a person can act on. */
export class DocumentError extends Error {
  constructor(
    message: string,
    /** 'too_large' | 'unsupported_type' | 'dangerous_type' | 'malformed' | 'archive_bomb' | 'archive_traversal' | 'xml_entities' | 'too_deep' | 'timeout' | 'out_of_memory' | 'temp_storage' | 'cancelled' | 'encrypted' | 'empty' | 'ocr_unavailable' */
    readonly code: string,
  ) {
    super(message);
    this.name = 'DocumentError';
  }
}

export const PARSER_VERSION = '5.0';
