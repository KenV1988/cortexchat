'use client';

import { useState } from 'react';
import { api } from '../../lib/client/api';
import type { ArtifactRow } from '../../lib/client/knowledgeTypes';

interface TableInfo {
  name: string;
  columns: string[];
  rows: number;
  truncated: boolean;
}

interface Result {
  table: string;
  columns: string[];
  rows: Array<Array<string | number | boolean | null>>;
  totalRows: number;
  computed: string[];
  warnings: string[];
}

const FUNCTIONS = ['sum', 'avg', 'count', 'min', 'max', 'median'] as const;

/**
 * Exact calculations over a table of a spreadsheet or CSV file. Every
 * number is computed by the application from the stored rows; no model
 * estimates anything and no generated code is run.
 */
export function DataAnalysis({ documentId, tables }: { documentId: string; tables: TableInfo[] }) {
  const [tableName, setTableName] = useState(tables[0]?.name ?? '');
  const [groupBy, setGroupBy] = useState('');
  const [fn, setFn] = useState<(typeof FUNCTIONS)[number]>('sum');
  const [column, setColumn] = useState('');
  const [result, setResult] = useState<Result | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<ArtifactRow | undefined>();
  const table = tables.find((t) => t.name === tableName) ?? tables[0];
  if (!table) return null;

  async function run(request: Record<string, unknown>) {
    setBusy(true);
    setError(undefined);
    setSaved(undefined);
    try {
      setResult(await api<Result>('/api/analysis', { method: 'POST', body: { documentId, table: table!.name, request } }));
    } catch (e) {
      setResult(undefined);
      setError(e instanceof Error ? e.message : 'The calculation failed.');
    } finally {
      setBusy(false);
    }
  }

  function runQuery() {
    if (fn !== 'count' && !column) {
      setError('Choose the column to calculate.');
      return;
    }
    void run({
      operation: 'query',
      ...(groupBy ? { groupBy: [groupBy] } : {}),
      aggregates: [{ fn, ...(column ? { column } : {}), as: `${fn}${column ? ` of ${column}` : ''}` }],
    });
  }

  async function save(format: 'xlsx' | 'csv') {
    if (!result) return;
    setBusy(true);
    setError(undefined);
    try {
      const numeric = result.columns.map((_, i) => result.rows.length > 0 && result.rows.every((r) => r[i] === null || typeof r[i] === 'number'));
      const spec = {
        kind: 'spreadsheet',
        title: `${result.table} — analysis`,
        sheets: [
          {
            name: 'Result',
            columns: result.columns.map((header, i) => ({ header: header || `Column ${i + 1}`, type: numeric[i] ? 'number' : 'text' })),
            rows: result.rows.map((r) => r.map((cell, i) => (numeric[i] ? cell : cell === null ? '' : String(cell)))),
            filter: true,
          },
        ],
      };
      const { artifact } = await api<{ artifact: ArtifactRow }>('/api/artifacts', { method: 'POST', body: { filename: `${result.table} analysis.${format}`, format, spec } });
      setSaved(artifact);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be created.');
    } finally {
      setBusy(false);
    }
  }

  const select = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-xs';
  const button = 'rounded-md border border-[var(--border)] px-2 py-0.5 text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-50';

  return (
    <section className="mt-3 rounded-md border border-[var(--border)] p-2" data-testid="data-analysis">
      <h3 className="text-sm font-semibold">Calculate</h3>
      <p className="text-xs text-[var(--text-muted)]">The numbers below are computed by cortexchat from the rows it stored — not estimated by a model.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        {tables.length > 1 && (
          <label className="flex items-center gap-1">
            Table
            <select className={select} value={table.name} onChange={(e) => setTableName(e.target.value)} data-testid="analysis-table">
              {tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({t.rows} rows)
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" className={button} disabled={busy} onClick={() => void run({ operation: 'profile' })} data-testid="analysis-profile">
          Columns and types
        </button>
        <button type="button" className={button} disabled={busy} onClick={() => void run({ operation: 'describe' })} data-testid="analysis-describe">
          Statistics
        </button>
        <button type="button" className={button} disabled={busy} onClick={() => void run({ operation: 'quality' })}>
          Data quality
        </button>
        <button type="button" className={button} disabled={busy} onClick={() => void run({ operation: 'duplicates' })}>
          Duplicate rows
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <select className={select} value={fn} onChange={(e) => setFn(e.target.value as (typeof FUNCTIONS)[number])} aria-label="Calculation" data-testid="analysis-fn">
          {FUNCTIONS.map((f) => (
            <option key={f} value={f}>
              {f === 'avg' ? 'average' : f}
            </option>
          ))}
        </select>
        of
        <select className={select} value={column} onChange={(e) => setColumn(e.target.value)} aria-label="Column" data-testid="analysis-column">
          <option value="">{fn === 'count' ? '(rows)' : 'choose a column…'}</option>
          {table.columns.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        for each
        <select className={select} value={groupBy} onChange={(e) => setGroupBy(e.target.value)} aria-label="Group by" data-testid="analysis-group">
          <option value="">(whole table)</option>
          {table.columns.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button type="button" className="rounded-md bg-[var(--accent)] px-2 py-0.5 text-xs text-white disabled:opacity-50" disabled={busy} onClick={runQuery} data-testid="analysis-run">
          Calculate
        </button>
      </div>
      {table.truncated && <p className="mt-1 text-xs text-amber-600">The file has more rows than were kept; calculations cover the stored rows only.</p>}
      {error && (
        <p className="mt-2 text-xs text-red-500" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="mt-2" data-testid="analysis-result">
          <ul className="text-xs text-[var(--text-muted)]">
            {result.computed.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
            {result.warnings.map((line, i) => (
              <li key={`w${i}`} className="text-amber-600">
                {line}
              </li>
            ))}
          </ul>
          <div className="mt-1 max-h-72 overflow-auto rounded-md border border-[var(--border)]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[var(--bg-subtle)]">
                <tr>
                  {result.columns.map((c, i) => (
                    <th key={i} className="px-2 py-1 font-medium">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(0, 200).map((row, r) => (
                  <tr key={r} className="border-t border-[var(--border)]">
                    {row.map((cell, i) => (
                      <td key={i} className={`px-2 py-1 ${typeof cell === 'number' ? 'text-right font-mono' : ''}`}>
                        {cell === null ? '' : String(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            {result.totalRows} row{result.totalRows === 1 ? '' : 's'}
            {result.totalRows > 200 ? ' (the first 200 are shown)' : ''}.{' '}
            <button type="button" className="underline" disabled={busy} onClick={() => void save('xlsx')} data-testid="analysis-save-xlsx">
              Save as Excel
            </button>{' '}
            ·{' '}
            <button type="button" className="underline" disabled={busy} onClick={() => void save('csv')}>
              Save as CSV
            </button>
            {saved && saved.status === 'ready' && (
              <>
                {' '}
                —{' '}
                <a className="text-[var(--accent)] underline" href={`/api/artifacts/${encodeURIComponent(saved.id)}/file`} data-testid="analysis-download">
                  Download {saved.filename}
                </a>
              </>
            )}
          </p>
        </div>
      )}
    </section>
  );
}
