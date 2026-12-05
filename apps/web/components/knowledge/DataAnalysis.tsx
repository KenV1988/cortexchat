'use client';

import { useState } from 'react';
import { api } from '../../lib/client/api';
import type { ArtifactRow } from '../../lib/client/knowledgeTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Button, Card, ErrorNotice, Notice, Select, Input } from '../ui';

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

const FINANCE_OPERATIONS = ['add_vat', 'remove_vat', 'margin', 'percentage_change', 'share', 'compound_growth', 'growth_rate', 'loan_payment'] as const;
type FinanceOperation = (typeof FINANCE_OPERATIONS)[number];
type FinanceField = 'net' | 'gross' | 'ratePercent' | 'cost' | 'price' | 'from' | 'to' | 'part' | 'total' | 'start' | 'end' | 'periods' | 'principal' | 'annualRatePercent' | 'payments' | 'paymentsPerYear';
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
const RESULT_NAMES = new Set(['net', 'vat', 'gross', 'profit', 'marginPercent', 'markupPercent', 'changePercent', 'sharePercent', 'endValue', 'ratePercent', 'payment', 'totalPaid', 'totalInterest']);

interface FinanceResult {
  values: Record<string, string | null>;
  computed: string;
  note: { en: string; et: string };
}

/**
 * VAT, margin, growth and loan arithmetic. The numbers come from
 * `POST /api/analysis/finance` (exact decimals, computed by the
 * application). A result is a calculation, not financial advice — the note
 * returned with it is always shown, in the interface language.
 */
export function FinanceCalculator() {
  const { t, lang } = useI18n();
  const [operation, setOperation] = useState<FinanceOperation>('add_vat');
  const [values, setValues] = useState<Partial<Record<FinanceField, string>>>({ paymentsPerYear: '12' });
  const [places, setPlaces] = useState('2');
  const [result, setResult] = useState<FinanceResult | undefined>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const fields = FINANCE_FIELDS[operation];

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
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card as="section" className="mt-3" data-testid="finance-calculator">
      <h3 className="text-fg text-base font-semibold">{t('analysis.finance.title')}</h3>
      <p className="text-fg-muted text-sm">{t('analysis.finance.intro')}</p>
      <form onSubmit={calculate} className="mt-3 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">{t('analysis.finance.operation')}</span>
          <Select
            className="w-auto max-w-full"
            value={operation}
            onChange={(e) => {
              setOperation(e.target.value as FinanceOperation);
              setResult(undefined);
              setError(undefined);
            }}
            data-testid="finance-operation"
          >
            {FINANCE_OPERATIONS.map((op) => (
              <option key={op} value={op}>
                {t(`analysis.finance.operations.${op}` as MessageKey)}
              </option>
            ))}
          </Select>
        </label>
        {fields.map((f) => (
          <label key={f} className="flex flex-col gap-1">
            <span className="font-medium">{t(`analysis.finance.fields.${f}` as MessageKey)}</span>
            <Input className="w-32" inputMode="decimal" required value={values[f] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))} data-testid={`finance-${f}`} />
          </label>
        ))}
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('analysis.finance.places')}</span>
          <Select className="w-20" value={places} onChange={(e) => setPlaces(e.target.value)}>
            {['0', '1', '2', '3', '4'].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </Select>
        </label>
        <Button type="submit" variant="primary" busy={busy} data-testid="finance-run">
          {busy ? t('analysis.finance.working') : t('analysis.finance.calculate')}
        </Button>
      </form>
      {error !== undefined && (
        <div className="mt-3" data-testid="finance-error">
          <ErrorNotice error={error} />
        </div>
      )}
      {result && (
        <div className="mt-3 text-sm" aria-live="polite" data-testid="finance-result">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {Object.entries(result.values).map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-fg-muted">{RESULT_NAMES.has(name) ? t(`analysis.finance.results.${name}` as MessageKey) : name}</dt>
                <dd className="font-mono">{value ?? t('analysis.finance.undefinedValue')}</dd>
              </div>
            ))}
          </dl>
          <p className="text-fg-muted mt-2 text-xs" data-testid="finance-note">
            {result.note[lang]}
          </p>
        </div>
      )}
    </Card>
  );
}

/**
 * Exact calculations over a table of a spreadsheet or CSV file. Every
 * number is computed by the application from the stored rows; no model
 * estimates anything and no generated code is run.
 */
export function DataAnalysis({ documentId, tables }: { documentId: string; tables: TableInfo[] }) {
  const { t } = useI18n();
  const [tableName, setTableName] = useState(tables[0]?.name ?? '');
  const [groupBy, setGroupBy] = useState('');
  const [fn, setFn] = useState<(typeof FUNCTIONS)[number]>('sum');
  const [column, setColumn] = useState('');
  const [result, setResult] = useState<Result | undefined>();
  const [error, setError] = useState<unknown>();
  const [hint, setHint] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<ArtifactRow | undefined>();
  const table = tables.find((x) => x.name === tableName) ?? tables[0];
  if (!table) return null;

  async function run(request: Record<string, unknown>) {
    setBusy(true);
    setError(undefined);
    setHint(undefined);
    setSaved(undefined);
    try {
      setResult(await api<Result>('/api/analysis', { method: 'POST', body: { documentId, table: table!.name, request } }));
    } catch (e) {
      setResult(undefined);
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function runQuery() {
    if (fn !== 'count' && !column) {
      setHint(t('analysis.chooseColumnError'));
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
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Card as="section" className="mt-3" data-testid="data-analysis">
        <h3 className="text-fg text-base font-semibold">{t('analysis.title')}</h3>
        <p className="text-fg-muted text-sm">{t('analysis.note')}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          {tables.length > 1 && (
            <label className="flex items-center gap-1.5">
              {t('analysis.table')}
              <Select className="h-control-sm w-auto text-sm" value={table.name} onChange={(e) => setTableName(e.target.value)} data-testid="analysis-table">
                {tables.map((x) => (
                  <option key={x.name} value={x.name}>
                    {t('analysis.tableOption', { name: x.name, rows: x.rows })}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <Button size="sm" disabled={busy} onClick={() => void run({ operation: 'profile' })} data-testid="analysis-profile">
            {t('analysis.profile')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void run({ operation: 'describe' })} data-testid="analysis-describe">
            {t('analysis.describe')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void run({ operation: 'quality' })}>
            {t('analysis.quality')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void run({ operation: 'duplicates' })}>
            {t('analysis.duplicates')}
          </Button>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <Select className="h-control-sm w-auto text-sm" value={fn} onChange={(e) => setFn(e.target.value as (typeof FUNCTIONS)[number])} aria-label={t('analysis.fnLabel')} data-testid="analysis-fn">
            {FUNCTIONS.map((f) => (
              <option key={f} value={f}>
                {t(`analysis.fn.${f}` as MessageKey)}
              </option>
            ))}
          </Select>
          <span>{t('analysis.of')}</span>
          <Select className="h-control-sm w-auto max-w-48 text-sm" value={column} onChange={(e) => setColumn(e.target.value)} aria-label={t('analysis.columnLabel')} data-testid="analysis-column">
            <option value="">{fn === 'count' ? t('analysis.rowsOption') : t('analysis.chooseColumn')}</option>
            {table.columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <span>{t('analysis.forEach')}</span>
          <Select className="h-control-sm w-auto max-w-48 text-sm" value={groupBy} onChange={(e) => setGroupBy(e.target.value)} aria-label={t('analysis.groupLabel')} data-testid="analysis-group">
            <option value="">{t('analysis.wholeTable')}</option>
            {table.columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Button size="sm" variant="primary" disabled={busy} onClick={runQuery} data-testid="analysis-run">
            {t('analysis.calculate')}
          </Button>
        </div>
        {table.truncated && (
          <Notice tone="warning" className="mt-2">
            {t('analysis.truncated')}
          </Notice>
        )}
        {hint && (
          <p className="text-danger mt-2 text-sm" role="alert">
            {hint}
          </p>
        )}
        {error !== undefined && <ErrorNotice error={error} className="mt-2" />}
        {result && (
          <div className="mt-3" data-testid="analysis-result">
            <ul className="text-fg-muted text-xs">
              {result.computed.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
              {result.warnings.map((line, i) => (
                <li key={`w${i}`} className="text-warning">
                  {line}
                </li>
              ))}
            </ul>
            <div className="border-line mt-1 max-h-72 overflow-auto rounded-md border">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-2 sticky top-0">
                  <tr>
                    {result.columns.map((c, i) => (
                      <th key={i} scope="col" className="px-2 py-1 font-medium">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.slice(0, 200).map((row, r) => (
                    <tr key={r} className="border-line border-t">
                      {row.map((cell, i) => (
                        <td key={i} className={`px-2 py-1 ${typeof cell === 'number' ? 'text-right font-mono' : ''}`}>
                          {/* Exact figures are shown as computed, not reformatted. */ cell === null ? '' : String(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-fg-muted mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span>
                {t('analysis.resultRows', { count: result.totalRows })} {result.totalRows > 200 ? t('analysis.first200') : ''}
              </span>
              <Button size="sm" disabled={busy} onClick={() => void save('xlsx')} data-testid="analysis-save-xlsx">
                {t('analysis.saveXlsx')}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void save('csv')}>
                {t('analysis.saveCsv')}
              </Button>
              {saved && saved.status === 'ready' && (
                <a className="text-accent-fg font-medium underline underline-offset-2" href={`/api/artifacts/${encodeURIComponent(saved.id)}/file`} data-testid="analysis-download">
                  {t('analysis.downloadFile', { name: saved.filename })}
                </a>
              )}
            </div>
          </div>
        )}
      </Card>
      <FinanceCalculator />
    </>
  );
}
