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

/** Every user-facing string of the money calculator, in one place (to be moved into the translation resources). */
const FINANCE_TEXT = {
  title: 'Money calculations',
  intro: 'Exact arithmetic done by cortexchat. Enter the figures; no model is involved.',
  operation: 'Calculation',
  places: 'Decimal places',
  calculate: 'Calculate',
  working: 'Calculating…',
  undefinedValue: 'not defined for these figures',
  failed: 'The calculation failed.',
  operations: {
    add_vat: 'Add VAT to a net price',
    remove_vat: 'Net price and VAT inside a gross price',
    margin: 'Profit, margin and markup',
    percentage_change: 'Percentage change',
    share: 'Share of a total',
    compound_growth: 'Value after compound growth',
    growth_rate: 'Growth rate per period',
    loan_payment: 'Loan payment (annuity)',
  },
  fields: {
    net: 'Net price',
    gross: 'Gross price',
    ratePercent: 'Rate, %',
    cost: 'Cost',
    price: 'Price',
    from: 'From',
    to: 'To',
    part: 'Part',
    total: 'Total',
    start: 'Start value',
    end: 'End value',
    periods: 'Periods',
    principal: 'Loan amount',
    annualRatePercent: 'Yearly interest, %',
    payments: 'Number of payments',
    paymentsPerYear: 'Payments per year',
  },
  results: {
    net: 'Net',
    vat: 'VAT',
    gross: 'Gross',
    profit: 'Profit',
    marginPercent: 'Margin, %',
    markupPercent: 'Markup, %',
    changePercent: 'Change, %',
    sharePercent: 'Share, %',
    endValue: 'End value',
    ratePercent: 'Rate per period, %',
    payment: 'Payment',
    totalPaid: 'Total paid',
    totalInterest: 'Total interest',
  },
} as const;

type FinanceOperation = keyof typeof FINANCE_TEXT.operations;
type FinanceField = keyof typeof FINANCE_TEXT.fields;
const WHOLE: ReadonlySet<FinanceField> = new Set<FinanceField>(['periods', 'payments', 'paymentsPerYear']);
const FINANCE_FIELDS: Record<FinanceOperation, FinanceField[]> = {
  add_vat: ['net', 'ratePercent'],
  remove_vat: ['gross', 'ratePercent'],
  margin: ['cost', 'price'],
  percentage_change: ['from', 'to'],
  share: ['part', 'total'],
  compound_growth: ['start', 'ratePercent', 'periods'],
  growth_rate: ['start', 'end', 'periods'],
  loan_payment: ['principal', 'annualRatePercent', 'payments', 'paymentsPerYear'],
};

interface FinanceResult {
  values: Record<string, string | null>;
  computed: string;
  note: { en: string; et: string };
}

/**
 * VAT, margin, growth and loan arithmetic. The numbers come from
 * `POST /api/analysis/finance` (exact decimals, computed by the
 * application). A result is a calculation, not financial advice — the note
 * returned with it is always shown.
 */
export function FinanceCalculator({ language = 'en' }: { language?: 'en' | 'et' }) {
  const [operation, setOperation] = useState<FinanceOperation>('add_vat');
  const [values, setValues] = useState<Partial<Record<FinanceField, string>>>({ paymentsPerYear: '12' });
  const [places, setPlaces] = useState('2');
  const [result, setResult] = useState<FinanceResult | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const fields = FINANCE_FIELDS[operation];
  const input = 'w-28 rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-1';

  async function calculate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    const request: Record<string, string | number> = { operation, places: Number(places) };
    for (const f of fields) {
      const raw = (values[f] ?? '').trim().replace(',', '.');
      request[f] = WHOLE.has(f) ? Number(raw) : raw;
    }
    try {
      setResult(await api<FinanceResult>('/api/analysis/finance', { method: 'POST', body: { request } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : FINANCE_TEXT.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-3 rounded-md border border-[var(--border)] p-2" data-testid="finance-calculator">
      <h3 className="text-sm font-semibold">{FINANCE_TEXT.title}</h3>
      <p className="text-xs text-[var(--text-muted)]">{FINANCE_TEXT.intro}</p>
      <form onSubmit={calculate} className="mt-2 flex flex-wrap items-end gap-2 text-xs">
        <label className="flex flex-col gap-0.5">
          {FINANCE_TEXT.operation}
          <select
            className="rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-1"
            value={operation}
            onChange={(e) => {
              setOperation(e.target.value as FinanceOperation);
              setResult(undefined);
              setError(undefined);
            }}
            data-testid="finance-operation"
          >
            {(Object.keys(FINANCE_TEXT.operations) as FinanceOperation[]).map((op) => (
              <option key={op} value={op}>
                {FINANCE_TEXT.operations[op]}
              </option>
            ))}
          </select>
        </label>
        {fields.map((f) => (
          <label key={f} className="flex flex-col gap-0.5">
            {FINANCE_TEXT.fields[f]}
            <input className={input} inputMode="decimal" required value={values[f] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))} data-testid={`finance-${f}`} />
          </label>
        ))}
        <label className="flex flex-col gap-0.5">
          {FINANCE_TEXT.places}
          <select className="rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-1" value={places} onChange={(e) => setPlaces(e.target.value)}>
            {['0', '1', '2', '3', '4'].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={busy} className="rounded border border-[var(--border)] px-2 py-1 font-medium disabled:opacity-50" data-testid="finance-run">
          {busy ? FINANCE_TEXT.working : FINANCE_TEXT.calculate}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-500" data-testid="finance-error">
          {error}
        </p>
      )}
      {result && (
        <div className="mt-2 text-xs" aria-live="polite" data-testid="finance-result">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {Object.entries(result.values).map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-[var(--text-muted)]">{(FINANCE_TEXT.results as Record<string, string>)[name] ?? name}</dt>
                <dd className="font-mono">{value ?? FINANCE_TEXT.undefinedValue}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-[var(--text-muted)]" data-testid="finance-note">
            {result.note[language]}
          </p>
        </div>
      )}
    </section>
  );
}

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
    <>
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
    <FinanceCalculator />
    </>
  );
}
