import type { MemoryRow } from '../../lib/client/memoryTypes';

/**
 * Where a memory stands, as one label. Derived only from fields the API
 * returns (`status`, `confirmation`, `provenance`), in this order: what no
 * longer holds first, then approval, then confirmation, then the source of
 * an unconfirmed memory. See docs/MEMORY.md → Confirmation policy.
 */
export const PROVENANCE_IDS = [
  'confirmed',
  'stated',
  'inferred',
  'tool',
  'unverified',
  'pending',
  'unconfirmed',
  'system',
  'historical',
  'archived',
  'merged',
] as const;
export type ProvenanceId = (typeof PROVENANCE_IDS)[number];

export function provenanceOf(
  m: Pick<MemoryRow, 'status' | 'confirmation' | 'provenance'>,
): ProvenanceId {
  if (m.status === 'superseded') return 'historical';
  if (m.status === 'archived') return 'archived';
  if (m.status === 'merged') return 'merged';
  if (m.confirmation === 'pending') return 'pending';
  if (m.confirmation === 'confirmed') return 'confirmed';
  switch (m.provenance) {
    case 'user_stated':
      return 'stated';
    case 'inferred':
      return 'inferred';
    case 'tool_verified':
      return 'tool';
    case 'assistant':
    case 'external':
      return 'unverified';
    case 'system':
      return 'system';
    default:
      return 'unconfirmed';
  }
}

/** Version and event reasons written by the memory API, mapped to message keys; anything else is shown as stored. */
export const KNOWN_REASONS: Record<string, string> = {
  'confirmed by the user': 'confirmedByUser',
  'edited by the user': 'editedByUser',
  'archived by the user': 'archivedByUser',
  'the user said both hold': 'bothHold',
  'conflict settled by the user': 'settled',
  'the user chose the other statement': 'otherChosen',
};
