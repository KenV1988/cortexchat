/**
 * Pure helpers for the agent pages: no React, no fetch. They only reshape
 * what the agent API returned; nothing here invents a value.
 */
import type { StepRow, TaskRow } from '../../lib/client/agentTypes';

export type TaskState = TaskRow['state'];
export type StepStatus = StepRow['status'];
export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** How each task state looks. Tone is never the only signal: an icon and the label go with it. */
export const STATE_TONE: Record<TaskState, StatusTone> = {
  CREATED: 'neutral',
  CLASSIFYING: 'info',
  PLANNING: 'info',
  WAITING_FOR_PERMISSION: 'warning',
  RUNNING: 'info',
  VERIFYING: 'info',
  PAUSED: 'neutral',
  COMPLETED: 'success',
  FAILED: 'danger',
  CANCELLED: 'neutral',
  INTERRUPTED: 'warning',
};

export const FINISHED_STATES: readonly TaskState[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

/**
 * The text mark of a step. A program that ran and reported failure (non-zero
 * exit code, time limit) is 'failed' and never shows the success mark.
 */
export const STEP_MARK: Record<StepStatus, string> = {
  pending: '…',
  running: '▶',
  ok: '✓',
  failed: '✗',
  error: '✗',
  denied: '⛔',
  cancelled: '■',
  unknown: '?',
};

export const STEP_TONE: Record<StepStatus, StatusTone> = {
  pending: 'neutral',
  running: 'info',
  ok: 'success',
  failed: 'danger',
  error: 'danger',
  denied: 'danger',
  cancelled: 'neutral',
  unknown: 'warning',
};

/** Splits a command line typed by a person into arguments: spaces separate, double quotes group. No shell is involved. */
export function splitArguments(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? '');
  return out;
}

/** A program and its arguments as one line, quoting the parts that need it. For display only; nothing is run from it. */
export function commandLine(parts: readonly string[]): string {
  return parts
    .map((part) => (/[\s"']/.test(part) || part === '' ? JSON.stringify(part) : part))
    .join(' ');
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  backend?: string;
  networkIsolated?: boolean;
}

/** The recorded result of `run_command`, when the step result is that JSON. Undefined for anything else. */
export function parseCommandResult(result: string | undefined): CommandResult | undefined {
  if (!result || !result.trimStart().startsWith('{')) return undefined;
  try {
    const value = JSON.parse(result) as Record<string, unknown>;
    if (!('exitCode' in value) || (typeof value.exitCode !== 'number' && value.exitCode !== null))
      return undefined;
    return {
      exitCode: value.exitCode as number | null,
      stdout: typeof value.stdout === 'string' ? value.stdout : '',
      stderr: typeof value.stderr === 'string' ? value.stderr : '',
      timedOut: value.timedOut === true,
      truncated: value.truncated === true,
      ...(typeof value.backend === 'string' ? { backend: value.backend } : {}),
      ...(typeof value.networkIsolated === 'boolean'
        ? { networkIsolated: value.networkIsolated }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/** Indented JSON when the text is JSON, otherwise the text unchanged. */
export function prettyResult(result: string): string {
  const trimmed = result.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return result;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return result;
  }
}

export interface ReportEntry {
  /** The marker number used in the report text ([S3] → 3). */
  n: number;
  url?: string;
  cited: boolean;
}

export interface ParsedReport {
  /** The report text without the sources list the application appended. */
  body: string;
  /** The application's list: which marker stands for which address, and whether it was cited. */
  entries: ReportEntry[];
}

/**
 * Separates a research report from the "Sources" list the application
 * appends to it (`lib/server/research.ts`). The markers in the report are
 * numbered in the order the evidence was supplied, which is not the order
 * of the retrieved-pages list, so the list is what connects a marker to a
 * page. If the text has no such list, the whole text is the body.
 */
export function parseReport(text: string): ParsedReport {
  const at = text.lastIndexOf('\n\nSources\n');
  if (at === -1) return { body: text, entries: [] };
  const entries: ReportEntry[] = [];
  for (const line of text.slice(at + '\n\nSources\n'.length).split('\n')) {
    const m = /^\[S(\d+)\]\s(.*)$/.exec(line.trim());
    if (!m) continue;
    const rest = m[2] ?? '';
    const url = /\s—\s(https?:\/\/[^\s,]+)/.exec(rest)?.[1];
    entries.push({
      n: Number(m[1]),
      ...(url ? { url } : {}),
      cited: !rest.endsWith('(supplied, not cited)'),
    });
  }
  if (entries.length === 0) return { body: text, entries: [] };
  return { body: text.slice(0, at), entries };
}

export type ReportPart = { text: string } | { marker: number };

/** The report body as text and citation markers, so a marker can link to its source. */
export function splitMarkers(body: string): ReportPart[] {
  const parts: ReportPart[] = [];
  let last = 0;
  for (const m of body.matchAll(/\[S(\d+)\]/g)) {
    if (m.index! > last) parts.push({ text: body.slice(last, m.index) });
    parts.push({ marker: Number(m[1]) });
    last = m.index! + m[0].length;
  }
  if (last < body.length) parts.push({ text: body.slice(last) });
  return parts;
}

/** The query a web_search step sent, or the address a web_fetch step asked for. */
export function stepArg(step: Pick<StepRow, 'args'>, key: 'query' | 'url'): string | undefined {
  const args = step.args as Record<string, unknown> | null | undefined;
  const value = args && typeof args === 'object' ? args[key] : undefined;
  return typeof value === 'string' ? value : undefined;
}

/** Number of result lines in a web_search step result ("title — address" per line). */
export function searchResultCount(result: string | undefined): number | undefined {
  if (result === undefined) return undefined;
  if (result.trim() === 'no results') return 0;
  return result.split('\n').filter((line) => / — https?:\/\//.test(line)).length;
}

/** Short form of an operation hash for display. */
export function shortHash(hash: string | undefined): string {
  return hash ? hash.slice(0, 12) : '';
}

/** Which report marker stands for a retrieved page, matched by address through the list the application appended to the report. */
export function entryFor(
  source: { url: string; finalUrl: string },
  entries: readonly ReportEntry[],
): ReportEntry | undefined {
  return entries.find(
    (e) => e.url !== undefined && (e.url === source.finalUrl || e.url === source.url),
  );
}
