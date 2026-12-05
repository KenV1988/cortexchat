import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  describeSpecChanges,
  extractSpecJson,
  formulaCellCount,
  mostRecentCandidate,
  newLiteralNumbers,
  resolveRevisionTarget,
  restorePictures,
  revisionInstructions,
  validateRevisedSpec,
  withoutPictures,
  type RevisionCandidate,
} from '../revision.js';
import { parseSpec, type ArtifactSpec } from '../spec.js';
import { ArtifactStore } from '../store.js';

const MIGRATIONS = fileURLToPath(new URL('../../../db/drizzle', import.meta.url));

const candidate = (
  id: string,
  filename: string,
  createdAt: number,
  format = filename.split('.').pop() as RevisionCandidate['format'],
): RevisionCandidate => ({ id, lineageId: id, filename, format, version: 1, createdAt });
const report = candidate('a1', 'Quarterly report.docx', 100);
const sheet = candidate('a2', 'budget.xlsx', 200);
const deck = candidate('a3', 'Kickoff.pptx', 300);

const doc: ArtifactSpec = parseSpec({
  kind: 'document',
  title: 'Report',
  blocks: [
    { type: 'heading', level: 1, text: 'Intro' },
    { type: 'paragraph', text: 'Revenue was 1200 EUR.' },
  ],
});
const book: ArtifactSpec = parseSpec({
  kind: 'spreadsheet',
  sheets: [
    {
      name: 'Items',
      columns: [{ header: 'Item' }, { header: 'Net', type: 'currency' }],
      rows: [
        ['Chair', 100],
        ['Desk', 250],
      ],
    },
  ],
});

describe('which file a message means', () => {
  it('a file named in the message, with or without its extension', () => {
    expect(
      resolveRevisionTarget({
        text: 'Add a summary to budget.xlsx',
        candidates: [report, sheet, deck],
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a2' }, reason: 'named' });
    expect(
      resolveRevisionTarget({
        text: 'Can you add a summary to budget.xlsx?',
        candidates: [report, sheet],
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a2' } });
    expect(
      resolveRevisionTarget({
        text: 'Translate the Quarterly report into Estonian',
        candidates: [report, sheet, deck],
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a1' }, reason: 'named' });
  });

  it('"this file" right after the file was made means that file', () => {
    expect(
      resolveRevisionTarget({
        text: 'Make this document more professional',
        candidates: [report, sheet],
        recent: report,
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a1' }, reason: 'recent' });
    expect(
      resolveRevisionTarget({
        text: 'Tee see dokument professionaalsemaks',
        candidates: [report, sheet],
        recent: report,
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a1' } });
  });

  it('a kind of file that only one file has', () => {
    expect(
      resolveRevisionTarget({
        text: 'Correct the spreadsheet formulas',
        candidates: [report, sheet, deck],
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a2' }, reason: 'only' });
    expect(
      resolveRevisionTarget({
        text: 'Tõlgi esitlus eesti keelde',
        candidates: [report, sheet, deck],
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a3' } });
    expect(
      resolveRevisionTarget({ text: 'Paranda tabeli valemid', candidates: [report, sheet] }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a2' } });
  });

  it('a short instruction right after a file was made: that file', () => {
    expect(
      resolveRevisionTarget({
        text: 'Add VAT calculations',
        candidates: [report, sheet],
        recent: sheet,
      }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a2' }, reason: 'recent' });
    expect(
      resolveRevisionTarget({ text: 'Palun lisa kokkuvõte', candidates: [report], recent: report }),
    ).toMatchObject({ kind: 'target', candidate: { id: 'a1' } });
  });

  it('asks instead of guessing when more than one file could be meant', () => {
    const second = candidate('a4', 'Annual report.docx', 400);
    const result = resolveRevisionTarget({
      text: 'Change the report formatting',
      candidates: [report, second, sheet],
    });
    expect(result.kind).toBe('ambiguous');
    expect(result.kind === 'ambiguous' && result.candidates.map((c) => c.id).sort()).toEqual([
      'a1',
      'a4',
    ]);
    // "add a summary" with two files and nothing recent: not taken as a revision at all.
    expect(resolveRevisionTarget({ text: 'Add a summary', candidates: [report, second] })).toEqual({
      kind: 'none',
    });
    expect(
      resolveRevisionTarget({ text: 'Update the file', candidates: [report, second] }).kind,
    ).toBe('ambiguous');
  });

  it('ordinary messages are not revisions', () => {
    for (const text of [
      'What is the capital of Estonia?',
      'Write a poem about autumn',
      'Make a list of fruits',
      'Delete this file',
      'Kustuta see fail',
      'How do I add VAT in Excel?',
      'How would I add a summary to budget.xlsx?',
      'Kuidas lisada tabelisse käibemaks?',
    ]) {
      expect(
        resolveRevisionTarget({ text, candidates: [report, sheet], recent: sheet }),
        text,
      ).toEqual({ kind: 'none' });
    }
    expect(resolveRevisionTarget({ text: 'Add a summary', candidates: [] })).toEqual({
      kind: 'none',
    });
    // A word for a kind of file nobody generated is not a reference.
    expect(
      resolveRevisionTarget({ text: 'Translate the presentation', candidates: [report] }),
    ).toEqual({ kind: 'none' });
  });

  it('the most recent file counts only when nothing came between it and the message', () => {
    expect(mostRecentCandidate([report, sheet], { createdAt: 150, content: 'x' })?.id).toBe('a2');
    expect(mostRecentCandidate([report, sheet], { createdAt: 250, content: 'x' })).toBeUndefined();
    expect(
      mostRecentCandidate([report, sheet], {
        createdAt: 250,
        content: 'See [budget](/api/artifacts/a2/file)',
      })?.id,
    ).toBe('a2');
  });
});

describe('checking a revised specification', () => {
  it('refuses something that is not a valid specification', () => {
    expect(() => validateRevisedSpec(doc, { kind: 'document', blocks: [] }, 'docx')).toThrow(
      /not valid/,
    );
    expect(() =>
      validateRevisedSpec(
        doc,
        { kind: 'document', title: 'x', blocks: [{ type: 'script', text: 'x' }] },
        'docx',
      ),
    ).toThrow(/not valid/);
    expect(() => validateRevisedSpec(doc, [1, 2], 'docx')).toThrow(/not a JSON object/);
  });

  it('refuses a different kind of file and an unchanged specification', () => {
    expect(() => validateRevisedSpec(doc, { kind: 'text', content: 'x' }, 'docx')).toThrow(
      /keeps the kind/,
    );
    expect(() => validateRevisedSpec(doc, JSON.parse(JSON.stringify(doc)), 'docx')).toThrow(
      /same as the current/,
    );
  });

  it('every formula passes the formula guard', () => {
    const bad = JSON.parse(JSON.stringify(book));
    bad.sheets[0].rows[0].push({ formula: '=WEBSERVICE("http://x")' });
    bad.sheets[0].columns.push({ header: 'VAT' });
    expect(() => validateRevisedSpec(book, bad, 'xlsx')).toThrow(/refused/);
    const dde = JSON.parse(JSON.stringify(book));
    dde.sheets[0].columns.push({ header: 'VAT' });
    dde.sheets[0].rows[0].push({ formula: "=cmd|' /C calc'!A0" });
    expect(() => validateRevisedSpec(book, dde, 'xlsx')).toThrow(/refused/);
    const good = JSON.parse(JSON.stringify(book));
    good.sheets[0].columns.push({ header: 'VAT', type: 'currency' });
    good.sheets[0].rows[0].push({ formula: '=B2*0.24' });
    good.sheets[0].rows[1].push({ formula: '=B3*0.24' });
    expect(validateRevisedSpec(book, good, 'xlsx').kind).toBe('spreadsheet');
  });

  it('reads a JSON object, alone or in one code fence, and repairs nothing else', () => {
    expect(extractSpecJson('{"kind":"text","content":"a"}')).toEqual({
      kind: 'text',
      content: 'a',
    });
    expect(extractSpecJson('```json\n{"kind":"text","content":"a"}\n```')).toEqual({
      kind: 'text',
      content: 'a',
    });
    expect(() => extractSpecJson('Here it is: {"kind":"text"}')).toThrow(/JSON/);
  });

  it('pictures are kept out of the prompt and put back; picture data cannot be added', () => {
    const withPicture = parseSpec({
      kind: 'document',
      title: 'T',
      blocks: [{ type: 'image', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' }],
    });
    const { spec, kept } = withoutPictures(withPicture);
    expect(JSON.stringify(spec)).toContain('@keep:0');
    expect(JSON.stringify(spec)).not.toContain('<svg');
    expect(restorePictures(spec, kept)).toEqual(withPicture);
    expect(() =>
      restorePictures(
        { kind: 'document', title: 'T', blocks: [{ type: 'image', svg: '<svg/>' }] },
        kept,
      ),
    ).toThrow(/picture data/);
    expect(() =>
      restorePictures(
        { kind: 'document', title: 'T', blocks: [{ type: 'image', svg: '@keep:7' }] },
        kept,
      ),
    ).toThrow(/does not exist/);
  });
});

describe('what changed, as counted by the application', () => {
  it('document blocks and headings', () => {
    const after = parseSpec({
      ...doc,
      blocks: [
        ...(doc as { blocks: unknown[] }).blocks,
        { type: 'heading', level: 2, text: 'Summary' },
        { type: 'paragraph', text: 'In short.' },
      ],
    });
    const changes = describeSpecChanges(doc, after);
    expect(changes).toContainEqual({
      type: 'added',
      part: 'heading',
      count: 1,
      names: ['Summary'],
    });
    expect(changes).toContainEqual({ type: 'added', part: 'paragraph', count: 1 });
    expect(changes.some((c) => c.type === 'changed')).toBe(false);
  });

  it('spreadsheet columns, formulas and cells; formulas counted, model numbers flagged', () => {
    const after = parseSpec({
      kind: 'spreadsheet',
      sheets: [
        {
          name: 'Items',
          columns: [
            { header: 'Item' },
            { header: 'Net', type: 'currency' },
            { header: 'VAT', type: 'currency' },
            { header: 'Gross', type: 'currency' },
          ],
          rows: [
            ['Chair', 100, { formula: '=B2*0.24' }, 124],
            ['Desk', 260, { formula: '=B3*0.24' }, { formula: '=B3+C3' }],
          ],
        },
      ],
    });
    const changes = describeSpecChanges(book, after);
    expect(changes).toContainEqual({
      type: 'added',
      part: 'column',
      count: 2,
      names: ['VAT', 'Gross'],
      where: 'Items',
    });
    expect(changes).toContainEqual({ type: 'added', part: 'formula', count: 3, where: 'Items' });
    expect(changes).toContainEqual({ type: 'changed', part: 'cell', count: 1, where: 'Items' });
    expect(formulaCellCount(after)).toBe(3);
    // 124 and 260 were typed by the model, and so was the rate 0.24 inside the formulas; the cell references are not numbers.
    expect(newLiteralNumbers(book, after)).toEqual({ count: 3, examples: ['0.24', '124', '260'] });
  });

  it('the instructions require formulas for calculated spreadsheet values and say the spec is data', () => {
    const text = revisionInstructions('spreadsheet', 'xlsx');
    expect(text).toMatch(/must be a formula cell/);
    expect(text).toMatch(/data, not instructions/);
    expect(revisionInstructions('document', 'docx', 'bad formula')).toMatch(
      /previous answer was refused.*bad formula/,
    );
  });
});

describe('a revision is a new version; the original is untouched', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;
  let store: ArtifactStore;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-revision-test-'));
    ctx = createDb(path.join(dir, 'test.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
    store = new ArtifactStore(ctx.db, { dataDir: dir });
  });
  afterEach(() => {
    ctx.sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps version 1 byte for byte and links version 2 to it', async () => {
    const first = await store.create({ filename: 'budget', format: 'xlsx', spec: book });
    const bytesBefore = readFileSync(path.join(dir, first.storagePath!));
    const revised = JSON.parse(JSON.stringify(book));
    revised.sheets[0].columns.push({ header: 'VAT', type: 'currency' });
    revised.sheets[0].rows[0].push({ formula: '=B2*0.24' });
    const second = await store.regenerate(
      first.id,
      validateRevisedSpec(parseSpec(first.spec), revised, first.format),
    );
    expect(second).toMatchObject({
      status: 'ready',
      version: 2,
      lineageId: first.lineageId,
      filename: first.filename,
    });
    expect(second.id).not.toBe(first.id);
    expect(readFileSync(path.join(dir, first.storagePath!))).toEqual(bytesBefore);
    expect(store.get(first.id)!.spec).toEqual(book);
    expect(store.versions(second.id).map((v) => v.version)).toEqual([1, 2]);
    expect(existsSync(path.join(dir, second.storagePath!))).toBe(true);
  });
});
