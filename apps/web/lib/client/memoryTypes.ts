/** Shapes of the memory and project API responses, as the UI uses them. */

export const KINDS = ['fact', 'preference', 'procedure', 'decision', 'task', 'project', 'goal', 'event', 'summary', 'entity_relation'] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_LABEL: Record<Kind, string> = {
  fact: 'Fact',
  preference: 'Preference',
  procedure: 'Standing instruction',
  decision: 'Decision',
  task: 'Task',
  project: 'Project note',
  goal: 'Goal',
  event: 'Event',
  summary: 'Summary',
  entity_relation: 'Relation',
};

export type Trust = 'confirmed' | 'extracted' | 'tool result' | 'inferred' | 'unverified' | 'awaiting approval' | 'historical' | 'archived' | 'merged';

export const TRUST_HINT: Record<Trust, string> = {
  confirmed: 'You said or confirmed this.',
  extracted: 'Taken from something you said in a conversation; not confirmed by you.',
  'tool result': 'Recorded by cortexchat from what an agent task actually did (files changed, commands run). Not something you said, and not confirmed by you.',
  inferred: 'Worked out from a conversation, not stated by you. Used with caution until you confirm it.',
  unverified: 'Came from the assistant or from outside. Never treated as established.',
  'awaiting approval': 'Sensitive detail: not used until you approve it.',
  historical: 'No longer true. Kept as history and shown only when you ask about the past.',
  archived: 'Set aside. Not used, can be restored.',
  merged: 'Was a duplicate; folded into another memory. Can be restored.',
};

export interface MemoryRow {
  id: string;
  kind: Kind;
  layer: string;
  subject?: string;
  attribute?: string;
  content: string;
  projectId?: string;
  projectName: string | null;
  conversationId?: string;
  sourceMessageId?: string;
  provenance: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  verifiedAt?: number;
  confidence: number;
  importance: number;
  sensitivity: string;
  longevity: string;
  confirmation: 'confirmed' | 'unconfirmed' | 'pending';
  status: 'current' | 'superseded' | 'archived' | 'merged';
  replacedBy?: string;
  validTo?: number;
  pinned: boolean;
  allowInIsolated: boolean;
  version: number;
  taskState?: 'open' | 'in_progress' | 'blocked' | 'done';
  conflictWith?: string;
  embeddingStatus: 'indexed' | 'pending' | 'failed';
  useCount: number;
  trust: Trust;
}

export interface MemoryCounts {
  total: number;
  current: number;
  superseded: number;
  archived: number;
  pending: number;
  conflicts: number;
  [key: string]: number;
}

export interface MemoryList {
  items: MemoryRow[];
  total: number;
  counts: MemoryCounts;
}

export interface SourceRef {
  id: string;
  conversationId?: string;
  messageId?: string;
  quote?: string;
  createdAt: number;
  conversationTitle: string | null;
  conversationExists: boolean;
  messageExists: boolean;
  messageRole: string | null;
  messageAt: number | null;
}

export interface EntityRef {
  id: string;
  type: string;
  name: string;
}

export interface RelationRow {
  id: string;
  subject: EntityRef;
  predicate: string;
  object: EntityRef;
  memoryId?: string;
  status: 'current' | 'superseded';
  confidence: number;
}

export interface MemoryDetail {
  memory: MemoryRow;
  sources: SourceRef[];
  versions: Array<{ version: number; snapshot: Record<string, unknown>; changedAt: number; changedBy?: string; reason?: string }>;
  events: Array<{ id: string; type: string; detail: Record<string, unknown>; createdAt: number }>;
  entities: EntityRef[];
  relations: RelationRow[];
  replacedBy: { id: string; content: string; status: string } | null;
  conflictsWith: { id: string; content: string; status: string } | null;
}

export interface MemorySettings {
  mode: 'normal' | 'read_only' | 'disabled';
  autoExtract: boolean;
  tokenBudget: number;
  sensitive: 'ask' | 'never' | 'store';
  archiveUnusedAfterDays: number;
  recallMessages: boolean;
}

export interface MemoryStatus {
  settings: MemorySettings;
  counts: MemoryCounts;
  forgotten: number;
  index: { embeddingModel: string | null; backend: string; total: number; indexed: number; pending: number; failed: number };
  maintenance: {
    jobs: Array<{ type: string; label: string; pending: number; running: number; failed: number; nextRunAt: number | null; lastError: string | null }>;
    paused: boolean;
  };
  recentActivity: Array<{ type: string; memoryId: string | null; relatedId: string | null; at: number }>;
}

export interface ProjectRow {
  id: string;
  name: string;
  aliases: string[];
  description: string;
  instructions: string;
  status: 'active' | 'paused' | 'done' | 'archived';
  repository?: string;
  urls: string[];
  summary: string;
  /** Headings are keys; the interface translates them. Items are stored memory text. */
  summarySections?: Array<{ key: 'decisions' | 'openTasks' | 'facts'; items: string[] }>;
  summaryUpdatedAt?: number;
  confirmed: boolean;
  /** Its data reaches only conversations and tasks inside the project; enforced by the server. */
  confidential?: boolean;
  createdAt: number;
  updatedAt: number;
  stats?: { conversations: number; memories: number; openTasks: number };
}

export interface ProjectDetail {
  project: ProjectRow;
  stats: { conversations: number; memories: number; openTasks: number };
  conversations: Array<{ id: string; title: string; updatedAt: number }>;
  decisions: MemoryRow[];
  tasks: MemoryRow[];
  facts: MemoryRow[];
  relations: RelationRow[];
}

/** A memory that was placed in a reply's prompt. */
export interface UsedMemory {
  id: string;
  kind: string;
  content: string;
  reasons: string[];
  standing: boolean;
  historical: boolean;
  projectName?: string;
}

export const REASON_LABEL: Record<string, string> = {
  standing: 'saved preference',
  keyword: 'same words',
  identifier: 'exact identifier',
  meaning: 'similar meaning',
  entity: 'mentions the same thing',
  related: 'related in the knowledge graph',
  project: 'same project',
  time: 'from the time you mentioned',
  topic: 'what you asked about',
  conflict: 'disagrees with another memory',
};

export function formatDate(ms: number | undefined | null): string {
  if (!ms) return '';
  return new Date(ms).toISOString().slice(0, 10);
}
