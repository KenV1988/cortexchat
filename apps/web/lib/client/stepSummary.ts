import type { MessageKey, Translate } from '../i18n';

/**
 * The agent timeline lines the application itself writes (state changes,
 * planning notes, approvals) are stored in English. This puts the known
 * ones into the interface language. What follows a fixed prefix — a tool
 * call, a search query, an address, a note — is shown as stored. Anything
 * not recognised is shown unchanged rather than guessed at.
 */
const FIXED: Record<string, string> = {
  'Task created': 'created',
  'Continuing without a plan': 'noPlan',
  'The plan was not valid JSON': 'badPlan',
  'The model call failed': 'modelFailed',
  'The reply was not a valid action': 'badReply',
  'Gave a closing answer': 'closing',
  'Nothing to verify deterministically': 'nothingToVerify',
  'Verification did not pass; sent back to work once': 'sentBack',
  'Progress could not be saved to memory': 'memoryFailed',
  'The supplementary review could not be run': 'reviewFailed',
};

const PREFIXES: Array<[RegExp, string]> = [
  [/^Needs approval: ([\s\S]+)$/, 'needsApproval'],
  [/^Denied by the user: ([\s\S]+)$/, 'denied'],
  [/^Search: ([\s\S]+)$/, 'search'],
  [/^Read: ([\s\S]+)$/, 'read'],
];

const STATES = new Set(['CREATED', 'CLASSIFYING', 'PLANNING', 'WAITING_FOR_PERMISSION', 'RUNNING', 'VERIFYING', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED']);

export function stepSummary(t: Translate, summary: string): string {
  const fixed = FIXED[summary];
  if (fixed) return t(`agents.timeline.text.${fixed}` as MessageKey);
  const transition = /^([A-Z_]+) → ([A-Z_]+)(?:: ([\s\S]*))?$/.exec(summary);
  if (transition && STATES.has(transition[1]!) && STATES.has(transition[2]!)) {
    const line = `${t(`agents.state.${transition[1]}` as MessageKey)} → ${t(`agents.state.${transition[2]}` as MessageKey)}`;
    return transition[3] ? `${line}: ${transition[3]}` : line;
  }
  const plan = /^Plan with (\d+) steps$/.exec(summary);
  if (plan) return t('agents.timeline.text.plan', { count: Number(plan[1]) });
  const searches = /^Planned (\d+) search\(es\)$/.exec(summary);
  if (searches) return t('agents.timeline.text.plannedSearches', { count: Number(searches[1]) });
  for (const [re, key] of PREFIXES) {
    const m = re.exec(summary);
    if (m) return t(`agents.timeline.text.${key}` as MessageKey, { detail: m[1]! });
  }
  return summary;
}
