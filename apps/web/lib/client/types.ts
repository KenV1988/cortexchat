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
}

export interface ConversationSummary {
  id: string;
  title: string;
  pinned: boolean;
  updatedAt: number;
  folderId: string | null;
}
