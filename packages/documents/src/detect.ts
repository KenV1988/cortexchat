import { fileTypeFromBuffer } from 'file-type';
import type { DocumentKind } from '@cortexchat/core';
import { DocumentError, type DocumentLimits } from './limits.js';
import { SafeZip } from './zip.js';

export interface DetectedType {
  kind: DocumentKind;
  mime: string;
  /** For 'code': the language, from the extension. For 'image': the format. */
  detail?: string;
  /** How it was decided: 'signature' (bytes), 'container' (ZIP contents), 'content' (text inspection), 'extension' (a hint among text formats only). */
  by: 'signature' | 'container' | 'content' | 'extension';
}

/** Text-based source formats recognised by extension. The extension only picks a label among text files; it never makes binary data acceptable. */
export const CODE_EXTENSIONS: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  py: 'python', php: 'php', css: 'css', scss: 'scss', less: 'less', sql: 'sql', ps1: 'powershell', psm1: 'powershell', bat: 'batch', cmd: 'batch', sh: 'shell', bash: 'shell',
  java: 'java', kt: 'kotlin', cs: 'csharp', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cc: 'cpp', go: 'go', rs: 'rust', rb: 'ruby', swift: 'swift', lua: 'lua', r: 'r', pl: 'perl',
  vue: 'vue', svelte: 'svelte', toml: 'toml', ini: 'ini', conf: 'ini', cfg: 'ini', env: 'ini', dockerfile: 'dockerfile', makefile: 'makefile', gradle: 'groovy', tf: 'terraform', graphql: 'graphql', proto: 'protobuf',
};

const IMAGE_MIMES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', 'image/tiff': 'tiff', 'image/gif': 'gif', 'image/avif': 'avif' };

/** Formats that are never accepted, with the reason shown to the user. */
const DANGEROUS: Record<string, string> = {
  'application/x-msdownload': 'a Windows program',
  'application/vnd.microsoft.portable-executable': 'a Windows program',
  'application/x-elf': 'a program',
  'application/x-mach-binary': 'a program',
  'application/x-sharedlib': 'a program library',
  'application/java-archive': 'a Java archive',
  'application/x-msi': 'a Windows installer',
  'application/vnd.ms-cab-compressed': 'a Windows cabinet archive',
  'application/x-apple-diskimage': 'a disk image',
  'application/x-sh': 'a script',
  'application/x-cfb': 'an old-format Office file (.doc/.xls/.ppt), which can carry macros and is not supported — save it as .docx/.xlsx/.pptx',
};
const ARCHIVES = new Set(['application/zip', 'application/x-7z-compressed', 'application/x-rar-compressed', 'application/vnd.rar', 'application/gzip', 'application/x-tar', 'application/x-bzip2', 'application/x-xz', 'application/zstd']);

function extensionOf(filename: string): string {
  const base = filename.replace(/\\/g, '/').split('/').pop() ?? '';
  const lower = base.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile') return lower;
  const dot = lower.lastIndexOf('.');
  return dot > 0 ? lower.slice(dot + 1) : '';
}

/** True when the bytes are valid UTF-8 (or UTF-16 with a byte-order mark) without binary control characters. */
export function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    try {
      return new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(bytes.subarray(2));
    } catch {
      return undefined;
    }
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Legacy Estonian and Western European files: accept Windows-1257/1252 only when the bytes look like text.
    const sample = bytes.subarray(0, 4096);
    let control = 0;
    for (const b of sample) if (b === 0 || (b < 9) || (b > 13 && b < 32 && b !== 27)) control++;
    if (control > 0) return undefined;
    try {
      const baltic = new TextDecoder('windows-1257').decode(bytes);
      const western = new TextDecoder('windows-1252').decode(bytes);
      // õ, ä, ö, ü, š, ž are placed identically or sensibly in 1257; prefer it when it yields Estonian letters.
      return /[õäöüšžÕÄÖÜŠŽ]/.test(baltic) ? baltic : western;
    } catch {
      return undefined;
    }
  }
  const head = text.slice(0, 8192);
  let control = 0;
  for (let i = 0; i < head.length; i++) {
    const c = head.charCodeAt(i);
    if (c === 0 || (c < 9) || (c > 13 && c < 32 && c !== 27)) control++;
  }
  if (control > head.length * 0.01 + 1) return undefined;
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function looksLikeDelimited(text: string, delimiter: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 20);
  if (lines.length < 2) return false;
  const counts = lines.map((l) => l.split(delimiter).length);
  return counts[0]! >= 2 && counts.filter((c) => c === counts[0]).length >= Math.ceil(lines.length * 0.8);
}

/**
 * Decides what a file is from its content. The file name is used only to
 * tell text formats apart (a .py file and a .md file are both text); it can
 * never turn a program into a document.
 */
export async function detectType(bytes: Uint8Array, filename: string, limits: DocumentLimits): Promise<DetectedType> {
  if (bytes.length === 0) throw new DocumentError('the file is empty', 'empty');
  if (bytes.length > limits.maxFileBytes) throw new DocumentError(`the file is larger than the limit of ${Math.round(limits.maxFileBytes / 1024 / 1024)} MB`, 'too_large');
  const ext = extensionOf(filename);

  // Executables and scripts with a shebang are refused whatever they are called.
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) throw new DocumentError('this is a Windows program, not a document; it was not opened', 'dangerous_type');
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) throw new DocumentError('this is a program, not a document; it was not opened', 'dangerous_type');

  const sniffed = await fileTypeFromBuffer(bytes);
  if (sniffed) {
    const mime = sniffed.mime as string;
    if (DANGEROUS[mime]) throw new DocumentError(`this is ${DANGEROUS[mime]}; it was not opened`, mime === 'application/x-cfb' ? 'unsupported_type' : 'dangerous_type');
    if (mime === 'application/pdf') return { kind: 'pdf', mime, by: 'signature' };
    if (IMAGE_MIMES[mime]) {
      if (bytes.length > limits.maxImageBytes) throw new DocumentError(`the image is larger than the limit of ${Math.round(limits.maxImageBytes / 1024 / 1024)} MB`, 'too_large');
      if (mime === 'image/gif' || mime === 'image/avif') return { kind: 'image', mime, detail: IMAGE_MIMES[mime]!, by: 'signature' };
      return { kind: 'image', mime, detail: IMAGE_MIMES[mime]!, by: 'signature' };
    }
    if (mime === 'application/rtf' || mime === 'text/rtf') return { kind: 'rtf', mime: 'application/rtf', by: 'signature' };
    if (mime === 'application/xml' || mime === 'text/xml') return { kind: 'xml', mime: 'application/xml', by: 'signature' };
    // A ZIP: decide from what is inside, not from what the sniffer or the name suggests.
    if (mime === 'application/zip' || /officedocument|opendocument|ms-excel|ms-word|ms-powerpoint|epub/.test(mime)) return detectContainer(bytes, limits);
    if (ARCHIVES.has(mime)) throw new DocumentError('archives are not imported; extract the files and add them individually', 'unsupported_type');
    if (mime.startsWith('audio/') || mime.startsWith('video/')) throw new DocumentError('audio and video files are not supported', 'unsupported_type');
    if (mime.startsWith('image/')) throw new DocumentError(`this image format (${mime}) is not supported; use PNG, JPEG, WebP or TIFF`, 'unsupported_type');
    if (!mime.startsWith('text/')) throw new DocumentError(`this file type (${mime}) is not supported`, 'unsupported_type');
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return detectContainer(bytes, limits);
  if (bytes.length >= 5 && String.fromCharCode(...bytes.subarray(0, 5)) === '{\\rtf') return { kind: 'rtf', mime: 'application/rtf', by: 'signature' };

  const text = decodeText(bytes);
  if (text === undefined) throw new DocumentError('the file is not a supported document: its content is binary data of an unknown type', 'unsupported_type');
  const head = text.slice(0, 4096).trimStart();
  if (/^#!\s*\//.test(head) && !CODE_EXTENSIONS[ext]) return { kind: 'code', mime: 'text/plain', detail: 'shell', by: 'content' };
  if (/^<\?xml\b/i.test(head)) {
    if (/<html[\s>]/i.test(head)) return { kind: 'html', mime: 'text/html', by: 'content' };
    return { kind: 'xml', mime: 'application/xml', by: 'content' };
  }
  if (/^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head) || (ext.startsWith('htm') && /<(head|body|div|p|h1|title)[\s>]/i.test(head))) return { kind: 'html', mime: 'text/html', by: 'content' };
  if (ext === 'svg' || /^<svg[\s>]/i.test(head)) return { kind: 'xml', mime: 'image/svg+xml', by: 'content' };
  if (ext === 'xml' || (/^<[A-Za-z_][\w.:-]*[\s>/]/.test(head) && /<\/[A-Za-z_][\w.:-]*>\s*$/.test(text.slice(-200)))) return { kind: 'xml', mime: 'application/xml', by: ext === 'xml' ? 'extension' : 'content' };
  if (ext === 'jsonl' || ext === 'ndjson') return { kind: 'jsonl', mime: 'application/x-ndjson', by: 'extension' };
  if (ext === 'json' || ((head.startsWith('{') || head.startsWith('[')) && isJson(text))) return { kind: 'json', mime: 'application/json', by: ext === 'json' ? 'extension' : 'content' };
  if (ext === 'yaml' || ext === 'yml') return { kind: 'yaml', mime: 'application/yaml', by: 'extension' };
  if (ext === 'tsv' || (ext !== 'csv' && looksLikeDelimited(text.slice(0, 20_000), '\t') && !CODE_EXTENSIONS[ext] && ext !== 'md' && ext !== 'txt')) return { kind: 'tsv', mime: 'text/tab-separated-values', by: ext === 'tsv' ? 'extension' : 'content' };
  if (ext === 'csv') return { kind: 'csv', mime: 'text/csv', by: 'extension' };
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return { kind: 'markdown', mime: 'text/markdown', by: 'extension' };
  if (CODE_EXTENSIONS[ext]) return { kind: 'code', mime: 'text/plain', detail: CODE_EXTENSIONS[ext]!, by: 'extension' };
  return { kind: 'text', mime: 'text/plain', by: 'content' };
}

function isJson(text: string): boolean {
  if (text.length > 5_000_000) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function detectContainer(bytes: Uint8Array, limits: DocumentLimits): DetectedType {
  const zip = new SafeZip(bytes, limits);
  // Macros and embedded programs are never executed; a macro-enabled file is read as data and the macro part is ignored.
  if (zip.has('[Content_Types].xml')) {
    if (zip.has('word/document.xml')) return { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', by: 'container' };
    if (zip.has('xl/workbook.xml')) return { kind: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', by: 'container' };
    if (zip.has('ppt/presentation.xml')) return { kind: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', by: 'container' };
    throw new DocumentError('this Office file is of a kind that is not supported', 'unsupported_type');
  }
  if (zip.has('mimetype') && zip.has('content.xml')) {
    const mimetype = (zip.readText('mimetype', 200) ?? '').trim();
    if (mimetype === 'application/vnd.oasis.opendocument.text') return { kind: 'odt', mime: mimetype, by: 'container' };
    if (mimetype === 'application/vnd.oasis.opendocument.spreadsheet') return { kind: 'ods', mime: mimetype, by: 'container' };
    if (mimetype === 'application/vnd.oasis.opendocument.presentation') return { kind: 'odp', mime: mimetype, by: 'container' };
    throw new DocumentError('this OpenDocument file is of a kind that is not supported', 'unsupported_type');
  }
  throw new DocumentError('archives are not imported; extract the files and add them individually', 'unsupported_type');
}

/** What the engine reads, as shown in the documentation and the upload dialog. */
export const SUPPORTED_FORMATS: Array<{ kind: DocumentKind; label: string; extensions: string[] }> = [
  { kind: 'pdf', label: 'PDF', extensions: ['pdf'] },
  { kind: 'docx', label: 'Word', extensions: ['docx', 'docm'] },
  { kind: 'odt', label: 'OpenDocument Text', extensions: ['odt'] },
  { kind: 'rtf', label: 'Rich Text', extensions: ['rtf'] },
  { kind: 'text', label: 'Plain text', extensions: ['txt', 'log'] },
  { kind: 'markdown', label: 'Markdown', extensions: ['md', 'markdown'] },
  { kind: 'html', label: 'HTML', extensions: ['html', 'htm'] },
  { kind: 'xlsx', label: 'Excel', extensions: ['xlsx', 'xlsm'] },
  { kind: 'ods', label: 'OpenDocument Spreadsheet', extensions: ['ods'] },
  { kind: 'csv', label: 'CSV', extensions: ['csv'] },
  { kind: 'tsv', label: 'TSV', extensions: ['tsv'] },
  { kind: 'pptx', label: 'PowerPoint', extensions: ['pptx', 'pptm'] },
  { kind: 'odp', label: 'OpenDocument Presentation', extensions: ['odp'] },
  { kind: 'json', label: 'JSON', extensions: ['json'] },
  { kind: 'jsonl', label: 'JSON Lines', extensions: ['jsonl', 'ndjson'] },
  { kind: 'xml', label: 'XML', extensions: ['xml', 'svg'] },
  { kind: 'yaml', label: 'YAML', extensions: ['yaml', 'yml'] },
  { kind: 'code', label: 'Source code', extensions: Object.keys(CODE_EXTENSIONS) },
  { kind: 'image', label: 'Image', extensions: ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', 'gif', 'avif'] },
];
