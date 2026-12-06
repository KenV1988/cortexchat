import { randomUUID } from 'node:crypto';
import type { Db } from '@cortexchat/db';
import { LOCAL_OWNER, conversations, memoryItems, projects } from '@cortexchat/db';
import { editDistance, foldText, tokenizeWords, typoTolerance } from '@cortexchat/core';
import { and, desc, eq, sql } from 'drizzle-orm';

export type ProjectStatus = 'active' | 'paused' | 'done' | 'archived';

export interface Project {
  id: string;
  ownerId: string;
  name: string;
  aliases: string[];
  description: string;
  instructions: string;
  status: ProjectStatus;
  repository?: string;
  urls: string[];
  summary: string;
  summaryUpdatedAt?: number;
  /** False while a project that was created automatically waits for the user to accept it. */
  confirmed: boolean;
  /**
   * A confidential project's conversations, memories, summaries, documents and
   * artifacts reach only conversations and tasks inside the project
   * (`decideAccess` in core). Off for every existing project (docs/PHASE8A0.md).
   */
  confidential: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectInput {
  name: string;
  aliases?: string[];
  description?: string;
  instructions?: string;
  status?: ProjectStatus;
  repository?: string | null;
  urls?: string[];
  confirmed?: boolean;
  confidential?: boolean;
}

export interface ProjectMention {
  project: Project;
  /** How it was recognised: its name, another name it goes by, or a misspelling of either. */
  via: 'name' | 'alias' | 'typo';
}

type Row = typeof projects.$inferSelect;

function parseList(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function toProject(row: Row): Project {
  return {
    id: row.id,
    ownerId: row.ownerId,
    name: row.name,
    aliases: parseList(row.aliases),
    description: row.description,
    instructions: row.instructions,
    status: row.status as ProjectStatus,
    ...(row.repository ? { repository: row.repository } : {}),
    urls: parseList(row.urls),
    summary: row.summary,
    ...(row.summaryUpdatedAt ? { summaryUpdatedAt: row.summaryUpdatedAt } : {}),
    confirmed: row.confirmed,
    confidential: row.confidential,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Lower-cased, accents folded, punctuation collapsed: the form names are compared in. */
export function normalizeName(name: string): string {
  return tokenizeWords(foldText(name)).join(' ');
}

/** Names a project answers to, normalised: its name, its aliases, its repository name and the hosts of its URLs. */
export function projectNames(project: Pick<Project, 'name' | 'aliases' | 'repository' | 'urls'>): string[] {
  const names = new Set<string>([normalizeName(project.name), ...project.aliases.map(normalizeName)]);
  if (project.repository) {
    const repo = project.repository.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop();
    if (repo) names.add(normalizeName(repo));
  }
  for (const url of project.urls) {
    const host = url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0]?.replace(/^www\./, '');
    if (host) {
      names.add(normalizeName(host));
      const label = host.split('.')[0];
      if (label && label.length >= 4) names.add(normalizeName(label));
    }
  }
  names.delete('');
  return [...names];
}

/**
 * Projects: named workspaces that own conversations, instructions and
 * memories. All access is limited to one owner.
 */
export class ProjectStore {
  private writes = 0;

  constructor(
    private readonly db: Db,
    readonly ownerId: string = LOCAL_OWNER,
    private readonly now: () => number = Date.now,
  ) {}

  /** Changes whenever a project is created, edited or removed; lets retrieval caches stay correct. */
  get epoch(): number {
    return this.writes;
  }

  list(options: { includeArchived?: boolean } = {}): Project[] {
    return this.db
      .select()
      .from(projects)
      .where(eq(projects.ownerId, this.ownerId))
      .orderBy(desc(projects.updatedAt))
      .all()
      .map(toProject)
      .filter((p) => options.includeArchived || p.status !== 'archived');
  }

  get(id: string): Project | undefined {
    const row = this.db.select().from(projects).where(and(eq(projects.id, id), eq(projects.ownerId, this.ownerId))).get();
    return row ? toProject(row) : undefined;
  }

  findByName(name: string): Project | undefined {
    const wanted = normalizeName(name);
    if (!wanted) return undefined;
    return this.list({ includeArchived: true }).find((p) => projectNames(p).includes(wanted));
  }

  create(input: ProjectInput): Project {
    const now = this.now();
    const id = randomUUID();
    this.writes++;
    this.db
      .insert(projects)
      .values({
        id,
        ownerId: this.ownerId,
        name: input.name.trim(),
        normalizedName: normalizeName(input.name),
        aliases: JSON.stringify(input.aliases ?? []),
        description: input.description ?? '',
        instructions: input.instructions ?? '',
        status: input.status ?? 'active',
        repository: input.repository ?? null,
        urls: JSON.stringify(input.urls ?? []),
        confirmed: input.confirmed ?? true,
        confidential: input.confidential ?? false,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return this.get(id)!;
  }

  update(id: string, patch: Partial<ProjectInput>): Project | undefined {
    if (!this.get(id)) return undefined;
    this.writes++;
    const set: Partial<typeof projects.$inferInsert> = { updatedAt: this.now() };
    if (patch.name !== undefined) {
      set.name = patch.name.trim();
      set.normalizedName = normalizeName(patch.name);
    }
    if (patch.aliases !== undefined) set.aliases = JSON.stringify(patch.aliases);
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.instructions !== undefined) set.instructions = patch.instructions;
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.repository !== undefined) set.repository = patch.repository;
    if (patch.urls !== undefined) set.urls = JSON.stringify(patch.urls);
    if (patch.confirmed !== undefined) set.confirmed = patch.confirmed;
    if (patch.confidential !== undefined) set.confidential = patch.confidential;
    this.db.update(projects).set(set).where(and(eq(projects.id, id), eq(projects.ownerId, this.ownerId))).run();
    return this.get(id);
  }

  setSummary(id: string, summary: string): void {
    this.writes++;
    this.db.update(projects).set({ summary, summaryUpdatedAt: this.now() }).where(and(eq(projects.id, id), eq(projects.ownerId, this.ownerId))).run();
  }

  /**
   * Removes the project. Its conversations and memories are kept and become
   * unassigned (the database clears the reference); nothing the user wrote is deleted.
   */
  delete(id: string): boolean {
    this.writes++;
    return this.db.delete(projects).where(and(eq(projects.id, id), eq(projects.ownerId, this.ownerId))).run().changes > 0;
  }

  stats(id: string): { conversations: number; memories: number; openTasks: number } {
    const count = (table: typeof conversations | typeof memoryItems, extra?: ReturnType<typeof sql>) =>
      this.db
        .select({ n: sql<number>`count(*)` })
        .from(table)
        .where(extra ? and(eq(table.projectId, id), extra) : eq(table.projectId, id))
        .get()?.n ?? 0;
    return {
      conversations: count(conversations),
      memories: count(memoryItems, sql`${memoryItems.status} = 'current'`),
      openTasks: count(memoryItems, sql`${memoryItems.status} = 'current' AND ${memoryItems.kind} = 'task' AND coalesce(${memoryItems.taskState}, 'open') NOT IN ('done', 'cancelled')`),
    };
  }

  /** The project most recently worked on (by conversation activity), excluding `exceptId`. */
  mostRecent(exceptId?: string): Project | undefined {
    const rows = this.db
      .select({ projectId: conversations.projectId, at: sql<number>`max(${conversations.updatedAt})` })
      .from(conversations)
      .where(and(eq(conversations.ownerId, this.ownerId), sql`${conversations.projectId} IS NOT NULL`, sql`${conversations.deletedAt} IS NULL`, eq(conversations.temporary, false)))
      .groupBy(conversations.projectId)
      .orderBy(desc(sql`max(${conversations.updatedAt})`))
      .all();
    for (const row of rows) {
      if (!row.projectId || row.projectId === exceptId) continue;
      const project = this.get(row.projectId);
      if (project && project.status !== 'archived') return project;
    }
    return undefined;
  }

  /**
   * Projects a text mentions — by name, by another name they go by, or by a
   * near-miss spelling of a long enough name. Short or common words never
   * match by typo.
   */
  mentionedIn(text: string): ProjectMention[] {
    const words = tokenizeWords(foldText(text));
    if (words.length === 0) return [];
    let remaining = ` ${words.join(' ')} `;
    const found = new Map<string, ProjectMention>();
    const all = this.list();
    // Longest names first, and what a name matched is taken out of the text: "Kenshop CRM" names
    // that project, not also the project called "Kenshop".
    const exact = all
      .flatMap((project) => projectNames(project).map((name) => ({ project, name, via: (name === normalizeName(project.name) ? 'name' : 'alias') as 'name' | 'alias' })))
      .filter((c) => c.name.length >= 2)
      .sort((a, b) => b.name.length - a.name.length);
    for (const c of exact) {
      if (!remaining.includes(` ${c.name} `)) continue;
      if (!found.has(c.project.id) || c.via === 'name') found.set(c.project.id, { project: c.project, via: c.via });
      // Other names of equal length may still match the same words (two projects sharing an alias).
      const sameLength = exact.some((o) => o !== c && o.name === c.name);
      if (!sameLength) remaining = remaining.split(` ${c.name} `).join('  ');
    }
    const left = tokenizeWords(remaining);
    for (const project of all) {
      if (found.has(project.id)) continue;
      for (const name of projectNames(project)) {
        if (name.includes(' ') || name.length < 5) continue;
        const tolerance = typoTolerance(name);
        if (tolerance > 0 && left.some((w) => Math.abs(w.length - name.length) <= tolerance && editDistance(w, name, tolerance) <= tolerance)) {
          found.set(project.id, { project, via: 'typo' });
          break;
        }
      }
    }
    return [...found.values()];
  }
}
