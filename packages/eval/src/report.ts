import type { TaskResult } from './runner.js';
import type { EvalCategory } from './tasks.js';

export interface CategorySummary {
  /** Automatically graded tasks. */
  graded: number;
  passed: number;
  /** passed / graded; null when nothing in the category was graded automatically. */
  accuracy: number | null;
  manual: number;
  skipped: number;
  errors: number;
}

export interface EvalSummary {
  graded: number;
  passed: number;
  accuracy: number | null;
  /** Share of attempted tasks whose reply finished normally. */
  completionRate: number | null;
  manual: number;
  skipped: number;
  errors: number;
  byCategory: Partial<Record<EvalCategory, CategorySummary>>;
  byLanguage: Record<'en' | 'et', { graded: number; passed: number; accuracy: number | null }>;
  /** Medians over the tasks that produced them. */
  medianTtftMs: number | null;
  medianTokensPerSecond: number | null;
  medianTotalMs: number | null;
  maxContextUtilization: number | null;
  /** Mean judge score over manual tasks that were judged; null without a judge. */
  meanJudgeScore: number | null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10;
}

const ratio = (a: number, b: number): number | null => (b === 0 ? null : Math.round((a / b) * 1000) / 1000);
const defined = (values: Array<number | undefined>): number[] => values.filter((v): v is number => v !== undefined);

export function summarize(results: TaskResult[]): EvalSummary {
  const byCategory: Partial<Record<EvalCategory, CategorySummary>> = {};
  const byLanguage: EvalSummary['byLanguage'] = { en: { graded: 0, passed: 0, accuracy: null }, et: { graded: 0, passed: 0, accuracy: null } };
  for (const r of results) {
    const c = (byCategory[r.category] ??= { graded: 0, passed: 0, accuracy: null, manual: 0, skipped: 0, errors: 0 });
    if (r.status === 'manual') c.manual++;
    else if (r.status === 'skipped') c.skipped++;
    else {
      // A failed call counts as a wrong answer: the user got nothing.
      c.graded++;
      byLanguage[r.language].graded++;
      if (r.status === 'error') c.errors++;
      if (r.passed) {
        c.passed++;
        byLanguage[r.language].passed++;
      }
    }
  }
  for (const c of Object.values(byCategory)) c.accuracy = ratio(c.passed, c.graded);
  for (const l of Object.values(byLanguage)) l.accuracy = ratio(l.passed, l.graded);

  const attempted = results.filter((r) => r.status !== 'skipped');
  const graded = results.filter((r) => r.status === 'graded' || r.status === 'error');
  const judged = defined(results.map((r) => r.judgeScore));
  const utilization = defined(results.map((r) => r.contextUtilization));
  return {
    graded: graded.length,
    passed: graded.filter((r) => r.passed).length,
    accuracy: ratio(graded.filter((r) => r.passed).length, graded.length),
    completionRate: ratio(attempted.filter((r) => r.completed).length, attempted.length),
    manual: results.filter((r) => r.status === 'manual').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    errors: results.filter((r) => r.status === 'error').length,
    byCategory,
    byLanguage,
    medianTtftMs: median(defined(results.map((r) => r.ttftMs))),
    medianTokensPerSecond: median(defined(results.map((r) => r.tokensPerSecond))),
    medianTotalMs: median(defined(results.map((r) => r.totalMs))),
    maxContextUtilization: utilization.length ? Math.max(...utilization) : null,
    meanJudgeScore: judged.length ? Math.round((judged.reduce((a, b) => a + b, 0) / judged.length) * 100) / 100 : null,
  };
}

const pct = (value: number | null) => (value === null ? 'n/a' : `${Math.round(value * 100)}%`);

export function formatSummary(model: string, summary: EvalSummary): string {
  const lines = [
    `Model: ${model}`,
    `Accuracy on automatically graded tasks: ${summary.passed}/${summary.graded} (${pct(summary.accuracy)})`,
    `  English ${summary.byLanguage.en.passed}/${summary.byLanguage.en.graded} (${pct(summary.byLanguage.en.accuracy)}) · Estonian ${summary.byLanguage.et.passed}/${summary.byLanguage.et.graded} (${pct(summary.byLanguage.et.accuracy)})`,
    `Replies that finished normally: ${pct(summary.completionRate)}`,
    `Speed (median): first output ${summary.medianTtftMs ?? 'n/a'} ms · ${summary.medianTokensPerSecond ?? 'n/a'} tokens/s · ${summary.medianTotalMs ?? 'n/a'} ms per task`,
    `Largest share of the context window used: ${pct(summary.maxContextUtilization)}`,
    '',
    'By category:',
  ];
  for (const [category, c] of Object.entries(summary.byCategory)) {
    const extras = [c.manual ? `${c.manual} for manual review` : '', c.skipped ? `${c.skipped} skipped` : '', c.errors ? `${c.errors} failed calls` : ''].filter(Boolean).join(', ');
    lines.push(`  ${category.padEnd(22)} ${c.graded ? `${c.passed}/${c.graded}` : '-'}${extras ? `  (${extras})` : ''}`);
  }
  lines.push('');
  lines.push(
    summary.manual
      ? `${summary.manual} task(s) need a person to judge them (writing quality, fluency)${summary.meanJudgeScore !== null ? `; an independent judge model scored them ${summary.meanJudgeScore}/5 on average — a second opinion, not a measurement` : ''}. Their replies are in the report.`
      : 'No manual tasks in this run.',
  );
  lines.push('This is a small built-in task set. It shows what this model can do on this computer; it is not a comparison with ChatGPT, Claude or any published benchmark.');
  return lines.join('\n');
}
