import type { SpecChange } from '@cortexchat/artifacts';
import type { MessageKey, Translate } from '../../lib/i18n';

/**
 * Words for a file revision: the lines that say what changed (counted by
 * the application from the two specifications) and the chat reply that
 * announces a new version. Plain functions of a translator, so the server
 * (chat reply) and the browser (revision dialog) say the same thing.
 */

const md = (text: string) => text.replace(/([\\[\]*_`<>])/g, '\\$1');

/** One line for one counted change. */
export function changeLine(t: Translate, change: SpecChange): string {
  if (change.type === 'title')
    return t('artifacts.revision.title', { before: change.before, after: change.after });
  const part = t(`artifacts.revision.part.${change.part}` as MessageKey, { count: change.count });
  let line = t(`artifacts.revision.${change.type}` as MessageKey, { count: change.count, part });
  if ('names' in change && change.names?.length) line += `: ${change.names.join(', ')}`;
  if (change.where) line += ` ${t('artifacts.revision.where', { where: change.where })}`;
  return line;
}

/** What a revision outcome needs to have for the reply (the server's `RevisionOutcome` has it). */
export interface RevisionResultLike {
  ok: boolean;
  message?: string;
  artifact?: {
    id: string;
    filename: string;
    version: number;
    validation?: { ok: boolean } | undefined;
    warnings: string[];
  };
  previous?: { version: number };
  changes?: SpecChange[];
  newNumbers?: { count: number; examples: string[] };
  formulaCells?: number;
  model?: { id: string; local: boolean };
}

/** The assistant message that reports a revision in a chat: a real download link and only what was counted or checked. */
export function revisionReplyText(
  t: Translate,
  outcome: RevisionResultLike,
  target: { filename: string },
): string {
  if (!outcome.ok || !outcome.artifact)
    return t('artifacts.revision.chat.failed', {
      name: target.filename,
      reason: outcome.message ?? '',
    });
  const a = outcome.artifact;
  const lines: string[] = [];
  lines.push(
    `**${t('artifacts.revision.chat.revised', { name: md(a.filename), n: a.version, url: `/api/artifacts/${a.id}/file` })}**`,
  );
  lines.push('');
  lines.push(t('artifacts.revision.honesty'));
  if (outcome.previous)
    lines.push(
      t('artifacts.revision.created', {
        name: a.filename,
        n: a.version,
        previous: outcome.previous.version,
      }),
    );
  if (outcome.model)
    lines.push(
      outcome.model.local
        ? t('artifacts.revision.model', { model: outcome.model.id })
        : t('artifacts.revision.modelCloud', { model: outcome.model.id }),
    );
  lines.push('');
  lines.push(`${t('artifacts.revision.changesTitle')}:`);
  const changes = outcome.changes ?? [];
  if (changes.length === 0) lines.push(`- ${t('artifacts.revision.noChanges')}`);
  for (const change of changes) lines.push(`- ${md(changeLine(t, change))}`);
  if (outcome.newNumbers && outcome.newNumbers.count > 0) {
    lines.push('');
    lines.push(
      t('artifacts.revision.newNumbers', {
        count: outcome.newNumbers.count,
        examples: outcome.newNumbers.examples.join(', '),
      }),
    );
  }
  if (outcome.formulaCells && outcome.formulaCells > 0) {
    lines.push('');
    lines.push(t('artifacts.revision.formulas', { count: outcome.formulaCells }));
  }
  lines.push('');
  lines.push(a.validation?.ok ? t('artifacts.checkedOk') : t('artifacts.checkedProblems'));
  if (a.warnings.length) lines.push(a.warnings.join(' '));
  return lines.join('\n');
}

/** The reply when more than one file could be meant: the list, and how to name one. Nothing is guessed. */
export function whichFileText(
  t: Translate,
  candidates: ReadonlyArray<{ filename: string; version: number }>,
): string {
  const lines = [t('artifacts.revision.chat.whichFile'), ''];
  for (const c of candidates.slice(0, 20))
    lines.push(
      `- ${md(t('artifacts.revision.chat.candidate', { name: c.filename, n: c.version }))}`,
    );
  lines.push('');
  lines.push(
    t('artifacts.revision.chat.whichFileHint', {
      example: t('artifacts.revision.chat.example', { name: candidates[0]?.filename ?? '' }),
    }),
  );
  return lines.join('\n');
}

/** Ids of generated files a message links to (`/api/artifacts/<id>/file`), in order, without repeats. */
export function linkedArtifactIds(content: string): string[] {
  const ids: string[] = [];
  for (const match of content.matchAll(
    /\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/file/g,
  ))
    if (!ids.includes(match[1]!)) ids.push(match[1]!);
  return ids;
}
