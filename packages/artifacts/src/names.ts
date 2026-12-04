import type { ArtifactFormat } from './spec.js';

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const CODE_EXTENSIONS: Record<string, string> = {
  javascript: 'js', js: 'js', typescript: 'ts', ts: 'ts', tsx: 'tsx', jsx: 'jsx', python: 'py', py: 'py', php: 'php', html: 'html', css: 'css', sql: 'sql',
  powershell: 'ps1', ps1: 'ps1', bash: 'sh', sh: 'sh', shell: 'sh', json: 'json', yaml: 'yaml', yml: 'yml', xml: 'xml', java: 'java', c: 'c', 'c++': 'cpp', cpp: 'cpp',
  'c#': 'cs', cs: 'cs', go: 'go', rust: 'rs', rs: 'rs', ruby: 'rb', rb: 'rb', kotlin: 'kt', swift: 'swift', markdown: 'md', md: 'md', toml: 'toml', ini: 'ini', bat: 'bat', txt: 'txt',
};

/** The extension a file of this format gets. Source code takes it from the language; an unknown language becomes .txt. */
export function extensionFor(format: ArtifactFormat, language?: string): string {
  if (format !== 'code') return format;
  return CODE_EXTENSIONS[(language ?? '').toLowerCase()] ?? 'txt';
}

/**
 * A file name that is safe on Windows, Linux and macOS: no path
 * separators, no control characters, no reserved device names, no leading
 * or trailing dots and spaces, bounded length — and always the extension
 * of the format that was actually generated.
 */
export function safeFilename(requested: string, extension: string): string {
  let base = requested
    .normalize('NFC')
     
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();
  // Drop a trailing extension of any kind: the real one is added below.
  base = base.replace(/\.[A-Za-z0-9]{1,8}$/, '');
  base = base.replace(/^[. ]+|[. ]+$/g, '').replace(/\s+/g, ' ');
  if (!base || /^_+$/.test(base)) base = 'file';
  if (RESERVED.test(base)) base = `_${base}`;
  if (base.length > 120) base = base.slice(0, 120).trim();
  return `${base}.${extension}`;
}
