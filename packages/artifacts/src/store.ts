import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { and, asc, desc, eq, or } from 'drizzle-orm';
import { LOCAL_OWNER, artifacts, type Db } from '@cortexchat/db';
import { generateArtifact, type GenerateContext } from './generate.js';
import { extensionFor, safeFilename } from './names.js';
import { ARTIFACT_FORMATS, ArtifactError, MIME_BY_FORMAT, parseSpec, type ArtifactFormat, type ArtifactSpec } from './spec.js';
import { validateArtifact, type ValidationExpectation, type ValidationResult } from './validate.js';
import { checkFormula, safeSheetNames } from './xlsx.js';

export interface Artifact {
  id: string;
  conversationId?: string;
  projectId?: string;
  taskId?: string;
  temporary: boolean;
  filename: string;
  format: ArtifactFormat;
  mime: string;
  sizeBytes: number;
  sha256?: string;
  /** Relative to the data directory, with forward slashes. */
  storagePath?: string;
  /** The specification as it was supplied. */
  spec: unknown;
  status: 'generating' | 'ready' | 'failed';
  validation?: ValidationResult;
  /** What could not be carried into the format (set on success), or why generation failed. */
  warnings: string[];
  error?: string;
  version: number;
  lineageId: string;
  createdAt: number;
}

export interface CreateArtifactInput {
  conversationId?: string;
  projectId?: string;
  taskId?: string;
  temporary?: boolean;
  filename: string;
  format: ArtifactFormat;
  spec: unknown;
}

export interface ArtifactStoreOptions {
  /** The application's data directory. Files are written under `<dataDir>/artifacts/`. */
  dataDir: string;
  ownerId?: string;
  now?: () => number;
  generate?: Pick<GenerateContext, 'pdf'>;
}

type Row = typeof artifacts.$inferSelect;

/** What the reopened file must contain, taken from the specification itself. */
export function expectationFor(spec: ArtifactSpec, format: ArtifactFormat): ValidationExpectation {
  if (spec.kind === 'document' && (format === 'docx' || format === 'pdf' || format === 'html' || format === 'md' || format === 'txt')) return { texts: [spec.title] };
  if (spec.kind === 'spreadsheet' && format === 'xlsx') {
    const formulas: string[] = [];
    for (const sheet of spec.sheets) for (const row of sheet.rows) for (const cell of row) if (cell !== null && typeof cell === 'object') formulas.push(checkFormula(cell.formula));
    return { sheets: safeSheetNames(spec.sheets.map((s) => s.name)), formulas: formulas.slice(0, 200) };
  }
  if (spec.kind === 'presentation') return { slides: spec.slides.length + (spec.slides[0]?.layout === 'title' ? 0 : 1), texts: [spec.slides[0]?.layout === 'title' ? spec.slides[0].title : spec.title] };
  return {};
}

/**
 * Generated files and their records. A file is written once, to a folder
 * of its own, and never overwritten: changing an artifact creates a new
 * version beside the old one.
 */
export class ArtifactStore {
  private readonly owner: string;
  private readonly root: string;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    private readonly options: ArtifactStoreOptions,
  ) {
    this.owner = options.ownerId ?? LOCAL_OWNER;
    this.root = path.resolve(options.dataDir, 'artifacts');
    this.now = options.now ?? Date.now;
  }

  /** Generates, validates and stores a file. Always returns the record; `status` says whether it worked. */
  async create(input: CreateArtifactInput): Promise<Artifact> {
    return this.produce(input, { version: 1 });
  }

  /** A new version of an artifact, from a changed specification or from the same one. Earlier versions stay. */
  async regenerate(id: string, newSpec?: unknown): Promise<Artifact> {
    const current = this.get(id);
    if (!current) throw new ArtifactError('That file does not exist.', 'not_found');
    const latest = this.versions(id).at(-1) ?? current;
    return this.produce(
      {
        ...(current.conversationId ? { conversationId: current.conversationId } : {}),
        ...(current.projectId ? { projectId: current.projectId } : {}),
        ...(current.taskId ? { taskId: current.taskId } : {}),
        temporary: current.temporary,
        filename: current.filename,
        format: current.format,
        spec: newSpec ?? current.spec,
      },
      { version: latest.version + 1, lineageId: current.lineageId },
    );
  }

  private async produce(input: CreateArtifactInput, lineage: { version: number; lineageId?: string }): Promise<Artifact> {
    if (!(ARTIFACT_FORMATS as readonly string[]).includes(input.format)) throw new ArtifactError(`"${String(input.format)}" is not a file format cortexchat can generate.`, 'unsupported_format');
    const id = randomUUID();
    const language = typeof input.spec === 'object' && input.spec !== null && typeof (input.spec as { language?: unknown }).language === 'string' ? (input.spec as { language: string }).language : undefined;
    const filename = safeFilename(input.filename, extensionFor(input.format, language));
    this.db
      .insert(artifacts)
      .values({
        id,
        ownerId: this.owner,
        conversationId: input.conversationId ?? null,
        projectId: input.projectId ?? null,
        taskId: input.taskId ?? null,
        temporary: input.temporary ?? false,
        filename,
        kind: input.format,
        mime: MIME_BY_FORMAT[input.format],
        spec: JSON.stringify(input.spec ?? null),
        status: 'generating',
        version: lineage.version,
        lineageId: lineage.lineageId ?? id,
        createdAt: this.now(),
      })
      .run();
    const dir = path.join(this.root, id);
    try {
      const spec = parseSpec(input.spec);
      const generated = await generateArtifact(spec, input.format, {
        title: filename.replace(/\.[^.]+$/, ''),
        ...(this.options.generate ?? {}),
        resolveArtifact: (artifactId) => {
          const source = this.get(artifactId);
          if (!source || source.status !== 'ready' || source.id === id) return undefined;
          return { name: source.filename, bytes: this.read(artifactId).bytes };
        },
      });
      const validation = await validateArtifact(input.format, generated.bytes, expectationFor(spec, input.format));
      if (!validation.ok) {
        const failed = validation.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
        this.db.update(artifacts).set({ status: 'failed', validation: JSON.stringify(validation), error: `The generated file did not pass its checks and was not saved (${failed.join('; ')}).`.slice(0, 2000) }).where(eq(artifacts.id, id)).run();
        return this.get(id)!;
      }
      mkdirSync(dir, { recursive: true });
      // 'wx': fails if the file exists. Nothing is ever overwritten.
      writeFileSync(path.join(dir, filename), generated.bytes, { flag: 'wx' });
      this.db
        .update(artifacts)
        .set({
          status: 'ready',
          sizeBytes: generated.bytes.length,
          sha256: createHash('sha256').update(generated.bytes).digest('hex'),
          storagePath: `artifacts/${id}/${filename}`,
          validation: JSON.stringify({ ...validation, warnings: generated.warnings }),
        })
        .where(eq(artifacts.id, id))
        .run();
    } catch (error) {
      this.removeFolder(id);
      const message = error instanceof Error ? error.message : String(error);
      this.db.update(artifacts).set({ status: 'failed', error: message.slice(0, 2000) }).where(eq(artifacts.id, id)).run();
    }
    return this.get(id)!;
  }

  get(id: string): Artifact | undefined {
    const row = this.db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.ownerId, this.owner))).get();
    return row ? this.toArtifact(row) : undefined;
  }

  /** Newest first. With `latestOnly`, one entry per artifact (its newest version). */
  list(filter: { conversationId?: string; projectId?: string; taskId?: string; latestOnly?: boolean; limit?: number } = {}): Artifact[] {
    const conditions = [eq(artifacts.ownerId, this.owner)];
    if (filter.conversationId) conditions.push(eq(artifacts.conversationId, filter.conversationId));
    if (filter.projectId) conditions.push(eq(artifacts.projectId, filter.projectId));
    if (filter.taskId) conditions.push(eq(artifacts.taskId, filter.taskId));
    const rows = this.db.select().from(artifacts).where(and(...conditions)).orderBy(desc(artifacts.createdAt), desc(artifacts.version)).limit(Math.min(filter.limit ?? 500, 2000)).all();
    const all = rows.map((r) => this.toArtifact(r));
    if (!filter.latestOnly) return all;
    const newest = new Map<string, Artifact>();
    for (const a of all) {
      const seen = newest.get(a.lineageId);
      if (!seen || a.version > seen.version) newest.set(a.lineageId, a);
    }
    return all.filter((a) => newest.get(a.lineageId) === a);
  }

  /** Every version of the artifact this id belongs to, oldest first. */
  versions(id: string): Artifact[] {
    const current = this.get(id);
    if (!current) return [];
    return this.db
      .select()
      .from(artifacts)
      .where(and(eq(artifacts.ownerId, this.owner), or(eq(artifacts.lineageId, current.lineageId), eq(artifacts.id, current.lineageId))))
      .orderBy(asc(artifacts.version), asc(artifacts.createdAt))
      .all()
      .map((r) => this.toArtifact(r));
  }

  /** The stored file. Refuses a path outside the artifact folder and a file whose content no longer matches its record. */
  read(id: string): { artifact: Artifact; bytes: Uint8Array } {
    const artifact = this.get(id);
    if (!artifact) throw new ArtifactError('That file does not exist.', 'not_found');
    if (artifact.status !== 'ready' || !artifact.storagePath) throw new ArtifactError(artifact.status === 'failed' ? `That file was not generated: ${artifact.error ?? 'unknown error'}` : 'That file is still being generated.', 'not_found');
    const absolute = path.resolve(this.options.dataDir, artifact.storagePath);
    if (!absolute.startsWith(this.root + path.sep)) throw new ArtifactError('The stored path of that file is outside the artifact folder.', 'outside_storage');
    if (!existsSync(absolute)) throw new ArtifactError('The file is no longer on disk.', 'not_found');
    const bytes = new Uint8Array(readFileSync(absolute));
    if (artifact.sha256 && createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw new ArtifactError('The file on disk was changed after it was generated and no longer matches its record.', 'outside_storage');
    return { artifact, bytes };
  }

  /** Deletes the record and its file. With `allVersions`, every version of the artifact. Returns how many were removed. */
  remove(id: string, options: { allVersions?: boolean } = {}): number {
    const targets = options.allVersions ? this.versions(id) : [this.get(id)].filter((a): a is Artifact => a !== undefined);
    for (const target of targets) {
      this.removeFolder(target.id);
      this.db.delete(artifacts).where(and(eq(artifacts.id, target.id), eq(artifacts.ownerId, this.owner))).run();
    }
    return targets.length;
  }

  /** Everything generated in one conversation: records and files. Used when a conversation (or a temporary chat) is deleted. */
  removeOfConversation(conversationId: string): number {
    const rows = this.db.select({ id: artifacts.id }).from(artifacts).where(and(eq(artifacts.ownerId, this.owner), eq(artifacts.conversationId, conversationId))).all();
    for (const row of rows) this.removeFolder(row.id);
    this.db.delete(artifacts).where(and(eq(artifacts.ownerId, this.owner), eq(artifacts.conversationId, conversationId))).run();
    return rows.length;
  }

  /**
   * Rows left in 'generating' by a stop of the application are marked failed, and folders without a
   * record are removed. Call once at start-up. Returns what was cleaned.
   */
  recover(): { interrupted: number; orphanFolders: number } {
    const stuck = this.db.select({ id: artifacts.id }).from(artifacts).where(and(eq(artifacts.ownerId, this.owner), eq(artifacts.status, 'generating'))).all();
    for (const row of stuck) {
      this.removeFolder(row.id);
      this.db.update(artifacts).set({ status: 'failed', error: 'The application stopped while this file was being generated. Generate it again.' }).where(eq(artifacts.id, row.id)).run();
    }
    let orphanFolders = 0;
    if (existsSync(this.root)) {
      for (const entry of readdirSync(this.root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) continue;
        const known = this.db.select({ id: artifacts.id }).from(artifacts).where(eq(artifacts.id, entry.name)).get();
        if (!known) {
          this.removeFolder(entry.name);
          orphanFolders++;
        }
      }
    }
    return { interrupted: stuck.length, orphanFolders };
  }

  private removeFolder(id: string): void {
    if (!/^[0-9a-f-]{36}$/.test(id)) return;
    const dir = path.join(this.root, id);
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) rmSync(path.join(dir, entry), { force: true, recursive: false });
    try {
      rmdirSync(dir);
    } catch {
      /* something else is in the folder; leave it */
    }
  }

  private toArtifact(row: Row): Artifact {
    let spec: unknown = null;
    try {
      spec = JSON.parse(row.spec);
    } catch {
      /* a record whose specification cannot be read can still be listed and deleted */
    }
    let validation: (ValidationResult & { warnings?: string[] }) | undefined;
    try {
      validation = row.validation ? (JSON.parse(row.validation) as ValidationResult & { warnings?: string[] }) : undefined;
    } catch {
      validation = undefined;
    }
    return {
      id: row.id,
      ...(row.conversationId ? { conversationId: row.conversationId } : {}),
      ...(row.projectId ? { projectId: row.projectId } : {}),
      ...(row.taskId ? { taskId: row.taskId } : {}),
      temporary: row.temporary,
      filename: row.filename,
      format: row.kind as ArtifactFormat,
      mime: row.mime,
      sizeBytes: row.sizeBytes,
      ...(row.sha256 ? { sha256: row.sha256 } : {}),
      ...(row.storagePath ? { storagePath: row.storagePath } : {}),
      spec,
      status: row.status as Artifact['status'],
      ...(validation ? { validation: { ok: validation.ok, checks: validation.checks } } : {}),
      warnings: validation?.warnings ?? [],
      ...(row.error ? { error: row.error } : {}),
      version: row.version,
      lineageId: row.lineageId ?? row.id,
      createdAt: row.createdAt,
    };
  }
}
