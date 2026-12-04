'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { formatSize, type ArtifactRow } from '../../lib/client/knowledgeTypes';
import { SAVE_FORMATS, artifactRequest, type SaveFormat } from '../../lib/client/markdownSpec';

interface Detail {
  artifact: ArtifactRow & { spec: unknown };
  versions: ArtifactRow[];
}

const button = 'rounded-md border border-[var(--border)] px-2 py-0.5 text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-50';

type Cell = string | number | boolean | null | { formula: string };
interface AnySpec {
  kind?: string;
  title?: string;
  content?: string;
  blocks?: Array<{ type: string; level?: number; text?: string; items?: string[]; ordered?: boolean; columns?: string[]; rows?: string[][]; caption?: string; chart?: { title?: string; type: string } }>;
  sheets?: Array<{ name: string; columns: Array<{ header: string }>; rows: Cell[][]; totals?: { label?: string; columns: Record<string, string> } }>;
  slides?: Array<{ layout: string; title: string; subtitle?: string; bullets?: string[]; columns?: string[]; rows?: string[][]; notes?: string }>;
}

function TablePreview({ columns, rows }: { columns: string[]; rows: Cell[][] }) {
  return (
    <div className="my-1 max-h-64 overflow-auto rounded border border-[var(--border)]">
      <table className="w-full text-left text-xs">
        <thead className="bg-[var(--bg-subtle)]">
          <tr>
            {columns.map((c, i) => (
              <th key={i} className="px-2 py-1 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 100).map((row, r) => (
            <tr key={r} className="border-t border-[var(--border)]">
              {columns.map((_, i) => {
                const cell = row[i];
                return (
                  <td key={i} className="px-2 py-1">
                    {cell === null || cell === undefined ? '' : typeof cell === 'object' ? cell.formula : String(cell)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 100 && <p className="px-2 py-1 text-xs text-[var(--text-muted)]">{rows.length - 100} more rows are in the file.</p>}
    </div>
  );
}

/**
 * Shows what a generated file contains, from the specification it was made
 * from. Everything is rendered as text by this page; the generated file
 * itself (which may be HTML or SVG) is never opened inside the application.
 */
function SpecPreview({ spec }: { spec: unknown }) {
  const s = (spec ?? {}) as AnySpec;
  if (s.kind === 'text') return <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">{(s.content ?? '').slice(0, 20_000)}</pre>;
  if (s.kind === 'document') {
    return (
      <div className="max-h-96 overflow-auto text-sm">
        <p className="text-base font-semibold">{s.title}</p>
        {(s.blocks ?? []).slice(0, 300).map((b, i) => {
          if (b.type === 'heading') return <p key={i} className={`mt-2 font-semibold ${b.level === 1 ? 'text-base' : 'text-sm'}`}>{b.text}</p>;
          if (b.type === 'paragraph') return <p key={i} className="mt-1 whitespace-pre-wrap">{b.text}</p>;
          if (b.type === 'list') return b.ordered ? <ol key={i} className="mt-1 list-decimal pl-5">{(b.items ?? []).map((t, j) => <li key={j}>{t}</li>)}</ol> : <ul key={i} className="mt-1 list-disc pl-5">{(b.items ?? []).map((t, j) => <li key={j}>{t}</li>)}</ul>;
          if (b.type === 'table') return <TablePreview key={i} columns={b.columns ?? []} rows={b.rows ?? []} />;
          if (b.type === 'chart') return <p key={i} className="mt-1 text-xs text-[var(--text-muted)]">[{b.chart?.type} chart{b.chart?.title ? `: ${b.chart.title}` : ''} — drawn in the file]</p>;
          if (b.type === 'image') return <p key={i} className="mt-1 text-xs text-[var(--text-muted)]">[picture{b.caption ? `: ${b.caption}` : ''} — in the file]</p>;
          return <hr key={i} className="my-2 border-[var(--border)]" />;
        })}
      </div>
    );
  }
  if (s.kind === 'spreadsheet') {
    return (
      <div className="text-sm">
        {(s.sheets ?? []).map((sheet, i) => (
          <div key={i} className="mb-2">
            <p className="font-medium">Sheet “{sheet.name}” — {sheet.rows.length} row{sheet.rows.length === 1 ? '' : 's'}</p>
            <TablePreview columns={sheet.columns.map((c) => c.header)} rows={sheet.rows} />
            {sheet.totals && <p className="text-xs text-[var(--text-muted)]">Last row: {Object.entries(sheet.totals.columns).map(([column, fn]) => `${fn} of ${column}`).join(', ')} — written as real spreadsheet formulas.</p>}
          </div>
        ))}
      </div>
    );
  }
  if (s.kind === 'presentation') {
    return (
      <ol className="max-h-96 space-y-2 overflow-auto text-sm">
        {(s.slides ?? []).map((slide, i) => (
          <li key={i} className="rounded border border-[var(--border)] p-2">
            <p className="text-xs text-[var(--text-muted)]">Slide {i + 1}</p>
            <p className="font-medium">{slide.title}</p>
            {slide.subtitle && <p>{slide.subtitle}</p>}
            {slide.bullets && <ul className="list-disc pl-5">{slide.bullets.map((b, j) => <li key={j}>{b}</li>)}</ul>}
            {slide.columns && <TablePreview columns={slide.columns} rows={slide.rows ?? []} />}
            {slide.notes && <p className="mt-1 text-xs text-[var(--text-muted)]">Notes: {slide.notes}</p>}
          </li>
        ))}
      </ol>
    );
  }
  return <p className="text-xs text-[var(--text-muted)]">No preview for this kind of file. Download it to open it.</p>;
}

/** Generated files: create one from text, preview, download, regenerate as a new version, delete. */
export function ArtifactCenter() {
  const [artifacts, setArtifacts] = useState<ArtifactRow[]>([]);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [format, setFormat] = useState<SaveFormat>('docx');
  const [open, setOpen] = useState<Detail | undefined>();
  const [specText, setSpecText] = useState<string | undefined>();

  const load = useCallback(async () => {
    setArtifacts((await api<{ artifacts: ArtifactRow[] }>('/api/artifacts')).artifacts);
  }, []);

  useEffect(() => {
    load().catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the files.'));
  }, [load]);

  async function create() {
    setError(undefined);
    const request = artifactRequest(format, text, title.trim() || undefined);
    if ('error' in request) {
      setError(request.error);
      return;
    }
    setBusy(true);
    try {
      const { artifact } = await api<{ artifact: ArtifactRow }>('/api/artifacts', { method: 'POST', body: request });
      if (artifact.status !== 'ready') setError(`The file was not created: ${artifact.error ?? 'unknown reason'}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be created.');
    } finally {
      setBusy(false);
    }
  }

  async function show(id: string) {
    setError(undefined);
    setSpecText(undefined);
    if (open?.artifact.id === id) {
      setOpen(undefined);
      return;
    }
    try {
      setOpen(await api<Detail>(`/api/artifacts/${encodeURIComponent(id)}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open the file.');
    }
  }

  async function regenerate(id: string, spec?: unknown) {
    setBusy(true);
    setError(undefined);
    try {
      const { artifact } = await api<{ artifact: ArtifactRow }>(`/api/artifacts/${encodeURIComponent(id)}/regenerate`, { method: 'POST', body: spec === undefined ? {} : { spec } });
      if (artifact.status !== 'ready') setError(`The new version was not created: ${artifact.error ?? 'unknown reason'}`);
      await load();
      setSpecText(undefined);
      setOpen(await api<Detail>(`/api/artifacts/${encodeURIComponent(artifact.id)}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be generated again.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(artifact: ArtifactRow) {
    if (!confirm(`Delete "${artifact.filename}" and all its versions?`)) return;
    try {
      await api(`/api/artifacts/${encodeURIComponent(artifact.id)}`, { method: 'DELETE' });
      if (open?.artifact.lineageId === artifact.lineageId) setOpen(undefined);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be deleted.');
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl p-4">
        <h1 className="text-xl font-semibold">Files</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          Files cortexchat generated: Word, Excel, PowerPoint, PDF and text formats. Each file is reopened after it is written to check that it is valid. They are kept in the application&apos;s own folder; nothing on your disk is overwritten, and no macros or scripts are ever written into them.
        </p>
        {error && (
          <p role="alert" className="mt-2 text-sm text-red-500" data-testid="files-error">
            {error}
          </p>
        )}

        <details className="mt-4 rounded-lg border border-[var(--border)] p-3" data-testid="file-create">
          <summary className="cursor-pointer text-sm font-medium">Create a file from text</summary>
          <p className="mt-1 text-xs text-[var(--text-muted)]">Write or paste text. Headings (#), lists (-) and tables (| a | b |) are carried into the file as real headings, lists and tables. The application converts the text itself; no model is involved.</p>
          <input className="mt-2 w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" aria-label="Title" maxLength={120} data-testid="file-title" />
          <textarea className="mt-2 h-40 w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'# Heading\n\nText…\n\n| Item | Amount |\n| --- | --- |\n| A | 10 |'} aria-label="Text" data-testid="file-text" />
          <div className="mt-2 flex items-center gap-2">
            <select className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 py-1 text-sm" value={format} onChange={(e) => setFormat(e.target.value as SaveFormat)} aria-label="Format" data-testid="file-format">
              {SAVE_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <button type="button" className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white disabled:opacity-50" disabled={busy || !text.trim()} onClick={() => void create()} data-testid="file-create-button">
              Create file
            </button>
          </div>
        </details>

        <ul className="mt-4 space-y-2" data-testid="file-list">
          {artifacts.map((a) => (
            <li key={a.id} className="rounded-lg border border-[var(--border)] p-2 text-sm" data-testid="file-row" data-status={a.status}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-all font-medium">{a.filename}</span>
                <span className="text-xs text-[var(--text-muted)]">
                  {a.status === 'ready' ? `${formatSize(a.sizeBytes)} · version ${a.version}` : a.status === 'failed' ? 'not created' : 'being created…'}
                  {a.validation ? ` · reopened and checked: ${a.validation.ok ? 'ok' : 'problems found'}` : ''}
                </span>
                {a.status === 'ready' && (
                  <a className={button} href={`/api/artifacts/${encodeURIComponent(a.id)}/file`} data-testid="file-download">
                    Download
                  </a>
                )}
                <button type="button" className={button} onClick={() => void show(a.id)} data-testid="file-preview">
                  {open?.artifact.id === a.id ? 'Close' : 'Preview'}
                </button>
                <button type="button" className={`${button} text-red-500`} onClick={() => void remove(a)} data-testid="file-delete">
                  Delete
                </button>
              </div>
              {a.status === 'failed' && <p className="mt-1 text-xs text-red-500">{a.error}</p>}
              {a.warnings.length > 0 && <p className="mt-1 text-xs text-amber-600">{a.warnings.join(' ')}</p>}
              {open?.artifact.id === a.id && (
                <div className="mt-2 border-t border-[var(--border)] pt-2" data-testid="file-preview-panel">
                  {open.artifact.validation && (
                    <ul className="mb-2 text-xs text-[var(--text-muted)]" data-testid="file-checks">
                      {open.artifact.validation.checks.map((c, i) => (
                        <li key={i} className={c.ok ? '' : 'text-red-500'}>
                          {c.ok ? '✓' : '✗'} {c.name}
                          {c.detail ? ` — ${c.detail}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                  <SpecPreview spec={open.artifact.spec} />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className={button} disabled={busy} onClick={() => void regenerate(a.id)} title="Generate the file again from the same content, as a new version" data-testid="file-regenerate">
                      Generate again
                    </button>
                    <button type="button" className={button} onClick={() => setSpecText(specText === undefined ? JSON.stringify(open.artifact.spec, null, 2) : undefined)}>
                      {specText === undefined ? 'Edit content' : 'Cancel editing'}
                    </button>
                  </div>
                  {specText !== undefined && (
                    <div className="mt-2">
                      <p className="text-xs text-[var(--text-muted)]">The content the file is generated from. Change it and generate a new version; the current version is kept.</p>
                      <textarea className="mt-1 h-56 w-full rounded-md border border-[var(--border)] bg-[var(--bg)] p-2 font-mono text-xs" value={specText} onChange={(e) => setSpecText(e.target.value)} aria-label="File content" />
                      <button
                        type="button"
                        className="mt-1 rounded-md bg-[var(--accent)] px-3 py-1 text-xs text-white disabled:opacity-50"
                        disabled={busy}
                        onClick={() => {
                          try {
                            void regenerate(a.id, JSON.parse(specText));
                          } catch {
                            setError('The content is not valid JSON.');
                          }
                        }}
                      >
                        Generate new version
                      </button>
                    </div>
                  )}
                  {open.versions.length > 1 && (
                    <ul className="mt-2 text-xs text-[var(--text-muted)]" data-testid="file-versions">
                      {open.versions.map((v) => (
                        <li key={v.id}>
                          Version {v.version} · {new Date(v.createdAt).toLocaleString()} · {v.status === 'ready' ? formatSize(v.sizeBytes) : v.status}{' '}
                          {v.status === 'ready' && (
                            <a className="underline" href={`/api/artifacts/${encodeURIComponent(v.id)}/file`}>
                              download
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          ))}
          {artifacts.length === 0 && <li className="text-sm text-[var(--text-muted)]">No files yet. Create one above, or use “Save as file” under a reply.</li>}
        </ul>
      </div>
    </div>
  );
}
