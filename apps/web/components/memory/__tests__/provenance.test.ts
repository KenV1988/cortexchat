import { describe, expect, it } from 'vitest';
import { DICTS, lookup } from '../../../lib/i18n';
import { PROVENANCE_IDS, provenanceOf } from '../provenance';

const row = (over: Partial<{ status: string; confirmation: string; provenance: string }>) =>
  ({
    status: 'current',
    confirmation: 'unconfirmed',
    provenance: 'user_stated',
    ...over,
  }) as Parameters<typeof provenanceOf>[0];

describe('provenanceOf', () => {
  it('keeps user-stated, inferred, tool and assistant memories apart while unconfirmed', () => {
    expect(provenanceOf(row({ provenance: 'user_stated' }))).toBe('stated');
    expect(provenanceOf(row({ provenance: 'inferred' }))).toBe('inferred');
    expect(provenanceOf(row({ provenance: 'tool_verified' }))).toBe('tool');
    expect(provenanceOf(row({ provenance: 'assistant' }))).toBe('unverified');
    expect(provenanceOf(row({ provenance: 'external' }))).toBe('unverified');
    expect(provenanceOf(row({ provenance: 'system' }))).toBe('system');
  });

  it('shows confirmed only for a confirmed memory, whatever its source', () => {
    expect(provenanceOf(row({ confirmation: 'confirmed', provenance: 'user_explicit' }))).toBe(
      'confirmed',
    );
    expect(provenanceOf(row({ confirmation: 'confirmed', provenance: 'user_confirmed' }))).toBe(
      'confirmed',
    );
    // A tool result is never shown as confirmed unless the user confirmed it.
    expect(provenanceOf(row({ provenance: 'tool_verified' }))).not.toBe('confirmed');
  });

  it('puts approval and history before confirmation', () => {
    expect(provenanceOf(row({ confirmation: 'pending' }))).toBe('pending');
    expect(provenanceOf(row({ status: 'superseded', confirmation: 'confirmed' }))).toBe(
      'historical',
    );
    expect(provenanceOf(row({ status: 'archived', confirmation: 'confirmed' }))).toBe('archived');
    expect(provenanceOf(row({ status: 'merged' }))).toBe('merged');
  });

  it('has a label and an explanation for every state in both languages', () => {
    for (const lang of ['en', 'et'] as const) {
      for (const id of PROVENANCE_IDS) {
        expect(lookup(DICTS[lang], `memory.prov.${id}.label`), `${lang} ${id}`).toBeTruthy();
        expect(lookup(DICTS[lang], `memory.prov.${id}.hint`), `${lang} ${id}`).toBeTruthy();
      }
    }
  });
});
