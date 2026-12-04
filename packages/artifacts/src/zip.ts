import { zipSync } from 'fflate';
import { ArtifactError } from './spec.js';

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

export const MAX_ZIP_BYTES = 200 * 1024 * 1024;

/** A flat entry name: the last path segment only, so nothing can be written outside the folder the archive is unpacked into. */
export function safeEntryName(raw: string): string {
   
  const flat = raw.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..').pop()?.replace(/[\u0000-\u001f:*?"<>|]/g, '_').replace(/^\.+/, '').trim();
  if (!flat) throw new ArtifactError(`"${raw.slice(0, 60)}" is not a usable file name for an archive.`, 'unsafe_content');
  return flat.slice(0, 150);
}

/** Packs exactly the given files, flat, with unique safe names. */
export function generateZip(entries: readonly ZipEntry[]): { bytes: Uint8Array; names: string[] } {
  if (entries.length === 0) throw new ArtifactError('An archive needs at least one file.', 'invalid_spec');
  const total = entries.reduce((n, e) => n + e.bytes.length, 0);
  if (total > MAX_ZIP_BYTES) throw new ArtifactError('The selected files are too large for one archive (limit 200 MB).', 'too_large');
  const files: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const entry of entries) {
    const name = safeEntryName(entry.name);
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    for (let k = 2; used.has(candidate.toLowerCase()); k++) candidate = `${stem} (${k})${ext}`;
    used.add(candidate.toLowerCase());
    files[candidate] = entry.bytes;
  }
  return { bytes: zipSync(files, { level: 6 }), names: Object.keys(files) };
}
