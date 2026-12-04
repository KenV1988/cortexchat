import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { conversations, folders } from '@cortexchat/db';
import { z } from 'zod';
import { getDb } from '../../../lib/server/db';
import { PublicError, readJson, route } from '../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_FOLDERS = 200;

function list() {
  const db = getDb();
  const counts = new Map(
    db
      .select({ folderId: conversations.folderId, n: sql<number>`count(*)` })
      .from(conversations)
      .where(sql`${conversations.folderId} IS NOT NULL AND ${conversations.deletedAt} IS NULL AND ${conversations.archivedAt} IS NULL`)
      .groupBy(conversations.folderId)
      .all()
      .map((r) => [r.folderId, r.n]),
  );
  return db
    .select()
    .from(folders)
    .orderBy(asc(folders.position), asc(folders.createdAt))
    .all()
    .map((f) => ({ id: f.id, name: f.name, position: f.position, createdAt: f.createdAt, conversations: counts.get(f.id) ?? 0 }));
}

export const GET = route('api/conversation-folders', async (): Promise<Response> => Response.json({ folders: list() }));

const createSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();

export const POST = route('api/conversation-folders', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createSchema, 4 * 1024);
  const db = getDb();
  const existing = list();
  if (existing.length >= MAX_FOLDERS) throw new PublicError(`There can be at most ${MAX_FOLDERS} folders.`, 409);
  const id = randomUUID();
  const position = existing.reduce((max, f) => Math.max(max, f.position), -1) + 1;
  db.insert(folders).values({ id, name: body.name, createdAt: Date.now(), position }).run();
  return Response.json({ id, name: body.name, position, conversations: 0 }, { status: 201 });
});

const orderSchema = z.object({ order: z.array(z.string().min(1).max(100)).min(1).max(MAX_FOLDERS) }).strict();

/** Sets the order of the folders: `order` lists folder ids, first on top. Folders left out keep their place after the listed ones. */
export const PATCH = route('api/conversation-folders', async (req: Request): Promise<Response> => {
  const body = await readJson(req, orderSchema, 32 * 1024);
  const db = getDb();
  const known = list();
  const listed = [...new Set(body.order)].filter((id) => known.some((f) => f.id === id));
  const rest = known.filter((f) => !listed.includes(f.id)).map((f) => f.id);
  db.transaction((tx) => {
    [...listed, ...rest].forEach((id, position) => tx.update(folders).set({ position }).where(eq(folders.id, id)).run());
  });
  return Response.json({ folders: list() });
});
