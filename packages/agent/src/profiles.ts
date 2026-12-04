import type { TaskBudget } from './taskStore.js';

/**
 * Agent profiles. A profile narrows what a task may do — which tools it can
 * ask for, how much it may spend, what is checked at the end. It can never
 * widen anything: the permission engine and the workspace decide what is
 * allowed, whatever the profile says. All profiles run on the model the
 * application chose for the task; none loads a model of its own.
 */

export const PROFILE_IDS = ['auto', 'coding', 'research', 'data_analyst', 'architect', 'security_reviewer', 'project_manager', 'personal_assistant'] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export interface AgentProfile {
  id: ProfileId;
  name: { en: string; et: string };
  description: { en: string; et: string };
  /** Builtin tools the profile may request. */
  tools: readonly string[];
  /** Whether tools of approved MCP servers are offered too. */
  mcp: boolean;
  budget: TaskBudget;
  /** What kind of model suits the work; the application maps it to an installed model. */
  modelPreference: 'coding' | 'reasoning' | 'general';
  /** Memory kinds supplied to the task. */
  memoryKinds: readonly string[];
  verification: {
    /** After files were changed, a command must have been run successfully before the task counts as verified. */
    checkAfterChange: boolean;
    /** One extra pass by the same model over the factual report. Supplementary; never decides completion. */
    review: boolean;
  };
  /** Extra guidance placed in the task's instructions. */
  guidance: string;
}

const READ = ['fs_list', 'fs_read', 'fs_stat', 'fs_hash', 'fs_compare', 'search_text', 'search_files'] as const;
const MATH = ['math_eval', 'math_stats', 'math_convert'] as const;
const WRITE = ['fs_write', 'fs_edit', 'fs_apply_patch', 'fs_mkdir', 'fs_move', 'fs_delete'] as const;
const GIT_READ = ['git_status', 'git_log', 'git_diff', 'git_branches'] as const;
const GIT_WRITE = ['git_create_branch', 'git_stage', 'git_commit', 'git_push'] as const;
const EXEC = ['run_command', 'run_shell'] as const;

const STANDARD: TaskBudget = { maxModelCalls: 30, maxToolCalls: 60, maxIterations: 30, maxOutputTokens: 24_000, maxDurationMs: 30 * 60_000 };
const SMALL: TaskBudget = { maxModelCalls: 12, maxToolCalls: 24, maxIterations: 12, maxOutputTokens: 8_000, maxDurationMs: 10 * 60_000 };
const LARGE: TaskBudget = { maxModelCalls: 50, maxToolCalls: 120, maxIterations: 50, maxOutputTokens: 40_000, maxDurationMs: 60 * 60_000 };

/** The most a task may be given, whatever a request asks for. */
export const BUDGET_CEILING: TaskBudget = { maxModelCalls: 100, maxToolCalls: 300, maxIterations: 100, maxOutputTokens: 100_000, maxDurationMs: 4 * 60 * 60_000 };

export const PROFILES: Record<ProfileId, AgentProfile> = {
  auto: {
    id: 'auto',
    name: { en: 'Auto', et: 'Automaatne' },
    description: { en: 'General tasks: reads, calculates, changes files and runs commands when you approve.', et: 'Üldised ülesanded: loeb, arvutab, muudab faile ja käivitab käske sinu loal.' },
    tools: [...READ, ...MATH, ...WRITE, ...GIT_READ, ...GIT_WRITE, ...EXEC],
    mcp: true,
    budget: STANDARD,
    modelPreference: 'general',
    memoryKinds: ['project', 'decision', 'task', 'preference', 'procedure', 'fact'],
    verification: { checkAfterChange: false, review: false },
    guidance: '',
  },
  coding: {
    id: 'coding',
    name: { en: 'Coding', et: 'Programmeerimine' },
    description: { en: 'Understands a repository, changes code, runs its tests and commits locally when you approve.', et: 'Mõistab repositooriumi, muudab koodi, käivitab testid ja teeb sinu loal kohaliku commiti.' },
    tools: [...READ, ...MATH, ...WRITE, ...GIT_READ, ...GIT_WRITE, ...EXEC],
    mcp: true,
    budget: LARGE,
    modelPreference: 'coding',
    memoryKinds: ['project', 'decision', 'task', 'procedure', 'preference'],
    verification: { checkAfterChange: true, review: true },
    guidance:
      'Read the relevant code before changing it. Make the smallest change that solves the problem. Do not touch files unrelated to the task. After changing code, run the tests or checks that cover it and read their output. Look at the actual diff before committing; commit only the files you changed for this task.',
  },
  research: {
    id: 'research',
    name: { en: 'Research', et: 'Uurimine' },
    description: { en: 'Reads and compares the files of the approved workspace and the documents of selected collections. It reaches the internet only in a research task for which you switched internet access on.', et: 'Loeb ja võrdleb heakskiidetud töökausta faile ning valitud kogude dokumente. Internetti kasutab ainult uurimisülesandes, mille jaoks oled internetiühenduse sisse lülitanud.' },
    tools: [...READ, ...MATH],
    mcp: false,
    budget: STANDARD,
    modelPreference: 'reasoning',
    memoryKinds: ['project', 'fact', 'decision'],
    verification: { checkAfterChange: false, review: false },
    guidance: 'Use only the files of the approved workspace as sources. Name the file and line a statement comes from. Say plainly when the sources do not answer the question.',
  },
  data_analyst: {
    id: 'data_analyst',
    name: { en: 'Data analyst', et: 'Andmeanalüütik' },
    description: { en: 'Reads data files, calculates with the built-in calculator and statistics, writes results.', et: 'Loeb andmefaile, arvutab sisseehitatud kalkulaatori ja statistikaga, kirjutab tulemused.' },
    tools: [...READ, ...MATH, 'fs_write', 'fs_mkdir', 'run_command'],
    mcp: false,
    budget: STANDARD,
    modelPreference: 'reasoning',
    memoryKinds: ['project', 'fact', 'decision'],
    verification: { checkAfterChange: false, review: false },
    guidance: 'Never do arithmetic in your head: use the math tools and report their results. State which rows or files a figure was computed from.',
  },
  architect: {
    id: 'architect',
    name: { en: 'Technical architect', et: 'Tehniline arhitekt' },
    description: { en: 'Studies a codebase and writes design notes. Does not run programs.', et: 'Uurib koodibaasi ja kirjutab disainimärkmeid. Programme ei käivita.' },
    tools: [...READ, ...MATH, ...GIT_READ, 'fs_write', 'fs_edit', 'fs_mkdir'],
    mcp: false,
    budget: STANDARD,
    modelPreference: 'reasoning',
    memoryKinds: ['project', 'decision', 'procedure'],
    verification: { checkAfterChange: false, review: false },
    guidance: 'Base every statement about the system on files you read. Separate what the code does today from what you propose.',
  },
  security_reviewer: {
    id: 'security_reviewer',
    name: { en: 'Security reviewer', et: 'Turvaülevaataja' },
    description: { en: 'Read-only review of a workspace for security problems. Cannot change or run anything.', et: 'Töökausta turvaprobleemide ülevaatus ainult lugemisõigusega. Midagi muuta ega käivitada ei saa.' },
    tools: [...READ, ...GIT_READ],
    mcp: false,
    budget: STANDARD,
    modelPreference: 'reasoning',
    memoryKinds: ['project', 'decision'],
    verification: { checkAfterChange: false, review: true },
    guidance: 'Report findings with file and line, what an attacker could do, and how certain you are. Do not report a problem you did not see in the code.',
  },
  project_manager: {
    id: 'project_manager',
    name: { en: 'Project manager', et: 'Projektijuht' },
    description: { en: 'Summarises the state of a project from its files and history. Read-only.', et: 'Võtab projekti seisu failide ja ajaloo põhjal kokku. Ainult lugemisõigus.' },
    tools: [...READ, ...MATH, ...GIT_READ],
    mcp: false,
    budget: SMALL,
    modelPreference: 'general',
    memoryKinds: ['project', 'task', 'decision', 'goal'],
    verification: { checkAfterChange: false, review: false },
    guidance: 'Report what is done, what is open and what blocks progress, each with the evidence you found.',
  },
  personal_assistant: {
    id: 'personal_assistant',
    name: { en: 'Personal assistant', et: 'Isiklik abiline' },
    description: { en: 'Small everyday tasks: calculations, conversions, reading notes in the workspace.', et: 'Väikesed igapäevased ülesanded: arvutused, teisendused, töökausta märkmete lugemine.' },
    tools: [...MATH, 'fs_list', 'fs_read', 'search_text', 'search_files'],
    mcp: false,
    budget: SMALL,
    modelPreference: 'general',
    memoryKinds: ['preference', 'fact', 'task', 'event'],
    verification: { checkAfterChange: false, review: false },
    guidance: '',
  },
};

export function isProfileId(value: unknown): value is ProfileId {
  return typeof value === 'string' && (PROFILE_IDS as readonly string[]).includes(value);
}

export function getProfile(id: string): AgentProfile {
  return isProfileId(id) ? PROFILES[id] : PROFILES.auto;
}

/** A requested budget, limited to the ceiling and never below one call. */
export function clampBudget(base: TaskBudget, requested: Partial<TaskBudget> = {}): TaskBudget {
  const pick = (key: keyof TaskBudget) => Math.max(1, Math.min(BUDGET_CEILING[key], Math.floor(requested[key] ?? base[key])));
  return { maxModelCalls: pick('maxModelCalls'), maxToolCalls: pick('maxToolCalls'), maxIterations: pick('maxIterations'), maxOutputTokens: pick('maxOutputTokens'), maxDurationMs: pick('maxDurationMs') };
}
