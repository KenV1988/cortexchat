import { unzipSync, type UnzipFileInfo } from 'fflate';
import { DocumentError, type DocumentLimits } from './limits.js';

/**
 * Opens a ZIP container (Office Open XML, OpenDocument) defensively:
 * the directory is read first, and nothing is inflated until entry count,
 * declared sizes, compression ratio and names have all passed. Only the
 * entries the caller asks for are inflated.
 */
export interface ZipDirectoryEntry {
  name: string;
  size: number;
  compressedSize: number;
}

function unsafeName(name: string): boolean {
  if (name.includes('\0')) return true;
  const normal = name.replace(/\\/g, '/');
  if (normal.startsWith('/') || /^[a-zA-Z]:/.test(normal)) return true;
  return normal.split('/').some((part) => part === '..');
}

/** Lists the directory without inflating anything, applying every limit. */
export function readZipDirectory(bytes: Uint8Array, limits: DocumentLimits): ZipDirectoryEntry[] {
  const entries: ZipDirectoryEntry[] = [];
  let total = 0;
  try {
    unzipSync(bytes, {
      filter: (file: UnzipFileInfo) => {
        entries.push({ name: file.name, size: file.originalSize, compressedSize: file.size });
        if (entries.length > limits.maxZipEntries) throw new DocumentError(`the file contains more than ${limits.maxZipEntries} parts`, 'archive_bomb');
        if (unsafeName(file.name)) throw new DocumentError('the file contains a part whose name points outside the archive', 'archive_traversal');
        total += file.originalSize;
        if (total > limits.maxZipBytes) throw new DocumentError('the file expands to more data than is allowed', 'archive_bomb');
        if (file.size > 0 && file.originalSize / file.size > limits.maxZipRatio && file.originalSize > 1024 * 1024) {
          throw new DocumentError('the file contains a part compressed far beyond what a document needs (possible decompression bomb)', 'archive_bomb');
        }
        return false; // inflate nothing yet
      },
    });
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    throw new DocumentError('the file is not a readable ZIP container (it may be damaged or encrypted)', 'malformed');
  }
  return entries;
}

export class SafeZip {
  readonly entries: ZipDirectoryEntry[];
  private readonly names: Set<string>;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly limits: DocumentLimits,
  ) {
    this.entries = readZipDirectory(bytes, limits);
    this.names = new Set(this.entries.map((e) => e.name));
  }

  has(name: string): boolean {
    return this.names.has(name);
  }

  list(pattern: RegExp): string[] {
    return this.entries.map((e) => e.name).filter((n) => pattern.test(n));
  }

  /** Inflates the named entries (and nothing else). The real inflated size is checked again — a directory can lie. */
  read(names: readonly string[], maxEach = this.limits.maxXmlBytes): Map<string, Uint8Array> {
    const wanted = new Set(names.filter((n) => this.names.has(n)));
    const out = new Map<string, Uint8Array>();
    if (wanted.size === 0) return out;
    for (const entry of this.entries) {
      if (wanted.has(entry.name) && entry.size > maxEach) throw new DocumentError(`a part of the file (${entry.name}) is larger than allowed`, 'too_large');
    }
    let inflated: Record<string, Uint8Array>;
    try {
      inflated = unzipSync(this.bytes, { filter: (file) => wanted.has(file.name) });
    } catch {
      throw new DocumentError('a part of the file could not be decompressed (the file may be damaged)', 'malformed');
    }
    let total = 0;
    for (const [name, data] of Object.entries(inflated)) {
      total += data.length;
      if (data.length > maxEach || total > this.limits.maxZipBytes) throw new DocumentError('the file expands to more data than is allowed', 'archive_bomb');
      out.set(name, data);
    }
    return out;
  }

  readText(name: string, maxBytes = this.limits.maxXmlBytes): string | undefined {
    const data = this.read([name], maxBytes).get(name);
    return data ? new TextDecoder('utf-8').decode(data) : undefined;
  }
}
