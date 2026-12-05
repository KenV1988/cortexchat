import { z } from 'zod';
import { reviseStoredArtifact } from '../../../../../lib/server/artifactRevisionRuntime';
import { PublicError, readJson, route } from '../../../../../lib/server/http';
import { getArtifactStore } from '../../../../../lib/server/knowledge';
import { presentArtifact } from '../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const reviseSchema = z.object({ instruction: z.string().trim().min(1).max(2000) }).strict();

const STATUS: Record<string, number> = { not_found: 404, no_model: 503 };

/**
 * Revises a generated file from a request in words: a model writes a
 * revised specification, the application validates it and generates a NEW
 * version (the earlier one is kept). Not editing of the original file.
 */
export const POST = route(
  'api/artifacts/[id]/revise',
  async (req: Request, context: RouteContext): Promise<Response> => {
    const { id } = await context.params;
    const body = await readJson(req, reviseSchema);
    if (!getArtifactStore().get(id)) throw new PublicError('file not found', 404);
    const outcome = await reviseStoredArtifact(id, body.instruction, req.signal);
    if (!outcome.ok) {
      return Response.json(
        {
          error: outcome.message,
          code: `revision_${outcome.code}`,
          ...(outcome.model ? { model: outcome.model } : {}),
          ...(outcome.failed ? { failed: presentArtifact(outcome.failed) } : {}),
        },
        { status: STATUS[outcome.code] ?? 422 },
      );
    }
    return Response.json(
      {
        artifact: presentArtifact(outcome.artifact),
        previous: presentArtifact(outcome.previous),
        versions: outcome.versions.map(presentArtifact),
        changes: outcome.changes,
        newNumbers: outcome.newNumbers,
        formulaCells: outcome.formulaCells,
        model: outcome.model,
        attempts: outcome.attempts,
      },
      { status: 201 },
    );
  },
);
