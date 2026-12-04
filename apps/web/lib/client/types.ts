import type { AttachmentInfo, SourceRow } from './knowledgeTypes';
import type { UsedMemory } from './memoryTypes';

export interface ClientMessage {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  model?: string;
  provider?: string;
  category?: string;
  tier?: string;
  escalated?: boolean;
  /** Absent for a complete message. 'partial' = stopped or cut short; 'error' = the provider failed mid-reply. */
  status?: 'partial' | 'error';
  /** True while this reply is still streaming. */
  pending?: boolean;
  /** Memories placed in this reply's prompt, when known from the live stream. */
  memoryUsed?: UsedMemory[];
  /** How many memories were placed in this reply's prompt (stored replies; the list is loaded on demand). */
  memoryCount?: number;
  /** The id the server stored this reply under (a live reply starts with a temporary one). */
  serverId?: string;
  /** Files sent with this (user) message. */
  attachments?: AttachmentInfo[];
  /** Numbered evidence placed in this reply's prompt, when known from the live stream. */
  sources?: SourceRow[];
  /** How many sources were supplied (stored replies; the list is loaded on demand). */
  sourceCount?: number;
  /** Markers the model wrote that matched no supplied source; they were removed from the text. */
  removedMarkers?: number[];
  /** How attached pictures reached the model for this reply. */
  images?: { count: number; seenByModel: boolean };
  /** Why this model was chosen, when known from the live stream. */
  reasoning?: string[];
  /** Shown at once but not yet confirmed as stored by the server (no actions that need a stored message). */
  local?: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  pinned: boolean;
  updatedAt: number;
  folderId: string | null;
  projectId?: string | null;
  temporary?: boolean;
  createdAt?: number;
  /** Set when archived: out of the ordinary list, still readable and searchable. */
  archivedAt?: number | null;
  /** Set while the conversation is deleted and can still be restored. */
  deletedAt?: number | null;
  /** Until when a deleted conversation can be restored (only in the `trash` view). */
  undoUntil?: number;
  /** The user named it; an automatic title never replaces it. */
  titleManual?: boolean;
  forkedFromConversationId?: string | null;
  forkedFromMessageId?: string | null;
}

/** A folder for conversations (`/api/conversation-folders`). */
export interface ConversationFolder {
  id: string;
  name: string;
  position: number;
  createdAt?: number;
  /** Conversations in it that are neither archived nor deleted. */
  conversations: number;
}

/** One stored version of a message (`…/messages/:mid/versions`). */
export interface MessageVersion {
  id: string;
  /** 1-based position among the versions, oldest first. */
  index: number;
  role: string;
  active: boolean;
  createdAt: number;
  status: 'partial' | 'error' | null;
  model: string | null;
  preview: string;
  length: number;
}

/** What deleting a conversation removes (`…/delete-preview`). */
export interface DeletePreview {
  title: string;
  temporary: boolean;
  undoSeconds: number;
  removed: { messages: number; earlierVersions: number; summaries: number; attachments: number; generatedFiles: number; agentTasks: number };
  memories: { onlyFromThisConversation: number; alsoFromElsewhere: number; keptByDefault: boolean };
}

export type SearchResultType = 'conversation' | 'message' | 'project' | 'memory' | 'document' | 'collection' | 'task' | 'artifact';

/** One result of `/api/search`. `snippet` is plain text; `ranges` are `[start, end)` offsets to highlight. */
export interface SearchHit {
  type: SearchResultType;
  id: string;
  title: string;
  snippet: string;
  ranges: Array<[number, number]>;
  href: string;
  at: number;
  projectId: string | null;
  detail: Record<string, string | number | boolean | null>;
}

export interface SearchResponse {
  query: string;
  tookMs: number;
  total: number;
  /** True when document passages were also compared by meaning (local embedding model). */
  semantic: boolean;
  results: Partial<Record<SearchResultType, { items: SearchHit[]; hasMore: boolean }>>;
}

/** The memory and project settings of one conversation. */
export interface ConversationMemoryInfo {
  projectId: string | null;
  memoryMode: 'normal' | 'read_only' | 'disabled' | null;
  isolated: boolean;
  noMemory: boolean;
  temporary: boolean;
}
