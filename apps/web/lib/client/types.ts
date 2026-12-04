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
}

export interface ConversationSummary {
  id: string;
  title: string;
  pinned: boolean;
  updatedAt: number;
  folderId: string | null;
  projectId?: string | null;
  temporary?: boolean;
}

/** The memory and project settings of one conversation. */
export interface ConversationMemoryInfo {
  projectId: string | null;
  memoryMode: 'normal' | 'read_only' | 'disabled' | null;
  isolated: boolean;
  noMemory: boolean;
  temporary: boolean;
}
