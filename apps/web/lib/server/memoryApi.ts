import 'server-only';
import { MEMORY_KINDS, MEMORY_LAYERS, type MemoryRecord } from '@cortexchat/core';
import type { IngestOutcome } from '@cortexchat/memory';
import { z } from 'zod';
import { PublicError } from './http';

/** Shapes shared by the memory routes. Every route validates against these before touching the store. */

export const kindSchema = z.enum(MEMORY_KINDS);
export const layerSchema = z.enum(MEMORY_LAYERS);
const text = (max: number) => z.string().trim().min(1).max(max);

export const newMemorySchema = z
  .object({
    kind: kindSchema,
    content: text(2000),
    layer: layerSchema.optional(),
    subject: z.string().trim().max(120).optional(),
    attribute: z.string().trim().max(80).optional(),
    projectId: z.string().min(1).max(100).nullable().optional(),
    pinned: z.boolean().optional(),
    allowInIsolated: z.boolean().optional(),
    importance: z.number().min(0).max(1).optional(),
    longevity: z.enum(['short', 'medium', 'long', 'permanent']).optional(),
    taskState: z.enum(['open', 'in_progress', 'blocked', 'done']).optional(),
    /** This replaces what was stored about the same thing. */
    update: z.boolean().optional(),
    /** Accepted for compatibility with older clients; a new id is always assigned. */
    id: z.string().max(200).optional(),
  })
  .strict();

export const memoryPatchSchema = z
  .object({
    content: text(2000).optional(),
    kind: kindSchema.optional(),
    layer: layerSchema.optional(),
    subject: z.string().trim().max(120).nullable().optional(),
    attribute: z.string().trim().max(80).nullable().optional(),
    projectId: z.string().min(1).max(100).nullable().optional(),
    pinned: z.boolean().optional(),
    allowInIsolated: z.boolean().optional(),
    importance: z.number().min(0).max(1).optional(),
    longevity: z.enum(['short', 'medium', 'long', 'permanent']).optional(),
    taskState: z.enum(['open', 'in_progress', 'blocked', 'done']).nullable().optional(),
    /** Confirm a memory that was inferred or is waiting for approval. */
    confirm: z.boolean().optional(),
    /** Move it out of use without deleting it. */
    archive: z.boolean().optional(),
    /** Settle a contradiction: this one is right, the one it conflicts with is superseded. */
    resolveConflict: z.enum(['keep_this', 'keep_both']).optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'nothing to change' });

/** How a record is sent to the browser: everything a person needs to judge it, nothing internal. */
export function presentMemory(record: MemoryRecord, projectNames: Map<string, string>) {
  return {
    ...record,
    projectName: record.projectId ? (projectNames.get(record.projectId) ?? null) : null,
    /** One word for the list: what kind of trust this memory has. */
    trust:
      record.status === 'superseded'
        ? 'historical'
        : record.status === 'archived'
          ? 'archived'
          : record.status === 'merged'
            ? 'merged'
            : record.confirmation === 'pending'
              ? 'awaiting approval'
              : record.confirmation === 'confirmed'
                ? 'confirmed'
                : record.provenance === 'assistant' || record.provenance === 'external'
                  ? 'unverified'
                  : record.provenance === 'tool_verified'
                    ? 'tool result'
                  : record.createdBy === 'extraction' && record.provenance === 'inferred'
                    ? 'inferred'
                    : 'extracted',
  };
}

const REJECTION: Record<string, string> = {
  empty: 'There is nothing to store.',
  too_long: 'That is too long for one memory. Split it into shorter statements.',
  secret: 'That looks like it contains a password, key or token. Secrets are never stored in memory.',
  suppressed: 'You asked for this to be forgotten earlier.',
  sensitive: 'Sensitive personal details are set not to be stored (Settings → Memory).',
  instruction_like: 'That reads as an instruction about the assistant\'s own rules, which memory cannot change.',
};

/** Turns an ingest outcome into a response body, or throws a readable error when nothing was stored. */
export function ingestResponse(outcome: IngestOutcome): { id: string; status: 'stored' | 'duplicate'; superseded: string[]; conflicts: string[] } {
  if (outcome.status === 'rejected') throw new PublicError(REJECTION[outcome.reason] ?? 'That could not be stored.', 422);
  if (outcome.status === 'duplicate') return { id: outcome.record.id, status: 'duplicate', superseded: [], conflicts: [] };
  return { id: outcome.record.id, status: 'stored', superseded: outcome.superseded.map((r) => r.id), conflicts: outcome.conflicts.map((r) => r.id) };
}

export function listParam<T extends string>(value: string | null, allowed: readonly T[]): T[] | undefined {
  if (!value) return undefined;
  const picked = value.split(',').filter((v): v is T => (allowed as readonly string[]).includes(v));
  return picked.length > 0 ? picked : undefined;
}

export const projectFields = {
  name: z.string().trim().min(1).max(120),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20),
  description: z.string().trim().max(2000),
  /** Shown to the model in this project's conversations. Never overrides the app's own rules. */
  instructions: z.string().trim().max(8000),
  status: z.enum(['active', 'paused', 'done', 'archived']),
  repository: z.string().trim().max(500).nullable(),
  urls: z.array(z.string().trim().min(1).max(500)).max(20),
};

