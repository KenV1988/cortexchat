import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { BENCH_DOCUMENT, BENCH_PRESENTATION, BENCH_SPREADSHEET } from '../benchmark/run.js';
import { renderChartSvg, svgToPng } from '../chart.js';
import { generateArtifact } from '../generate.js';
import { ArtifactError, type ArtifactFormat } from '../spec.js';
import { readPdfText, validateArtifact } from '../validate.js';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const part = (bytes: Uint8Array, name: string) => text(unzipSync(bytes)[name]!);

describe('generators → independent reader', () => {
  it('writes a Word document with headings, lists, a table, header, footer and a chart picture', async () => {
    const out = await generateArtifact(BENCH_DOCUMENT, 'docx');
    const v = await validateArtifact('docx', out.bytes, { texts: ['Müügiaruanne: õäöü šž ÕÄÖÜ ŠŽ', 'Õunamahl', 'Tabel 1. Tooted', 'Konfidentsiaalne', 'Koostatud automaatselt'] });
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    const files = Object.keys(unzipSync(out.bytes));
    expect(files.some((f) => f.startsWith('word/media/'))).toBe(true);
    expect(part(out.bytes, 'word/document.xml')).toContain('<w:tbl>');
    expect(part(out.bytes, 'word/document.xml')).toMatch(/w:pStyle w:val="Heading1"/);
  });

  it('writes a workbook with typed cells, formulas, totals, filter, frozen header and a value list', async () => {
    const out = await generateArtifact(BENCH_SPREADSHEET, 'xlsx');
    const v = await validateArtifact('xlsx', out.bytes, { sheets: ['Tulud', 'Märkused'], formulas: ['B2*1.24', 'SUM(B2:B4)', 'SUM(F2:F4)'], texts: ['Jaanuar', 'Kokku'] });
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    const sheet = part(out.bytes, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<c r="B2" s="4"><v>1200.5</v></c>'); // a number, with the currency style
    expect(sheet).toContain('<c r="D2" s="6"><v>46053</v></c>'); // 2026-01-31 as a date serial
    expect(sheet).toContain('<autoFilter ref="A1:F4"/>');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<formula1>"Makstud,Ootel"</formula1>');
    expect(sheet).toContain('<c r="B5" s="10"><f>SUM(B2:B4)</f></c>');
    expect(part(out.bytes, 'xl/workbook.xml')).toContain('fullCalcOnLoad="1"');
  });

  it('writes a presentation with a title slide, bullets, a table, pictures and speaker notes', async () => {
    const out = await generateArtifact(BENCH_PRESENTATION, 'pptx');
    const v = await validateArtifact('pptx', out.bytes, { slides: 5, texts: ['Kvartali ülevaade õäöü', 'Šokolaad müüs hästi', 'Kõneleja märkmed: rõhuta kasvu.', 'Joonis 1'] });
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    const files = Object.keys(unzipSync(out.bytes));
    expect(files.filter((f) => f.startsWith('ppt/media/')).length).toBe(2);
    expect(files).toContain('ppt/notesSlides/notesSlide2.xml');
    expect(part(out.bytes, 'ppt/slides/slide3.xml')).toContain('<a:tbl>');
  });

  it('writes a PDF with selectable text on every page, and page numbers', async () => {
    const out = await generateArtifact(BENCH_DOCUMENT, 'pdf');
    const v = await validateArtifact('pdf', out.bytes, { texts: ['Müügiaruanne: õäöü šž ÕÄÖÜ ŠŽ', 'Õunamahl', 'Teine lehekülg.'] });
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    const { pages } = await readPdfText(out.bytes);
    expect(pages.length).toBe(2);
    expect(pages[0]).toContain('1 / 2');
    expect(pages[1]).toContain('2 / 2');
    expect(pages[1]).toContain('Konfidentsiaalne');
  });

  it('says so when a PDF needs characters no available font has, instead of writing them silently wrong', async () => {
    const spec = { kind: 'document', title: 'Привет', blocks: [{ type: 'paragraph', text: 'мир' }] };
    const none = await generateArtifact(spec, 'pdf', { pdf: { fontCandidates: [] } });
    expect(none.warnings.join(' ')).toMatch(/no font covering these characters/);
    const estonian = await generateArtifact({ kind: 'document', title: 'Õäöü šž', blocks: [] }, 'pdf', { pdf: { fontCandidates: [] } });
    expect(estonian.warnings).toEqual([]);
  });

  it('writes Markdown, HTML and plain text from the same document', async () => {
    const md = text((await generateArtifact(BENCH_DOCUMENT, 'md')).bytes);
    expect(md).toContain('## Kokkuvõte');
    expect(md).toContain('| Õunamahl | 12 | 2,50 |');
    const html = await generateArtifact(BENCH_DOCUMENT, 'html');
    expect(text(html.bytes)).toContain('<th>Toode</th>');
    expect(text(html.bytes)).toContain("default-src 'none'");
    expect((await validateArtifact('html', html.bytes)).ok).toBe(true);
    expect(text((await generateArtifact(BENCH_DOCUMENT, 'txt')).bytes)).toContain('Õunamahl\t12\t2,50');
  });

  it('writes CSV with a byte-order mark and leaves formula cells empty with a warning', async () => {
    const out = await generateArtifact(BENCH_SPREADSHEET, 'csv');
    expect([...out.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(out.warnings.join(' ')).toMatch(/formula cell\(s\) were left empty/);
    expect((await validateArtifact('csv', out.bytes)).ok).toBe(true);
    const second = text((await generateArtifact(BENCH_SPREADSHEET, 'csv', { sheet: 'Märkused' })).bytes);
    expect(second).toContain('Šabloon õäöü');
  });

  it('draws the same chart every time, as SVG and PNG', async () => {
    const chart = { type: 'line' as const, categories: ['a', 'b'], series: [{ name: 's', values: [1, -2] }] };
    expect(renderChartSvg(chart)).toBe(renderChartSvg(chart));
    const png = await svgToPng(renderChartSvg(chart));
    expect(png.width).toBeGreaterThan(100);
    const pie = await generateArtifact({ kind: 'chart', chart: { type: 'pie', categories: ['x', 'y'], series: [{ name: 'p', values: [3, 1] }] } }, 'svg');
    expect(text(pie.bytes)).toContain('(75%)');
    expect((await validateArtifact('png', (await generateArtifact({ kind: 'chart', chart }, 'png')).bytes)).ok).toBe(true);
  });

  it('pretty-prints JSON and refuses content that is not JSON', async () => {
    expect(text((await generateArtifact({ kind: 'text', content: '{"a":[1,2]}' }, 'json')).bytes)).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}\n');
    await expect(generateArtifact({ kind: 'text', content: '{a:1}' }, 'json')).rejects.toMatchObject({ code: 'invalid_spec' });
  });

  it('takes the extension of source code from its language', async () => {
    expect((await generateArtifact({ kind: 'text', content: 'print(1)', language: 'python' }, 'code')).extension).toBe('py');
    expect((await generateArtifact({ kind: 'text', content: 'x', language: 'brainfog' }, 'code')).extension).toBe('txt');
  });

  it('refuses a format that does not fit the specification, and a specification that does not fit the schema', async () => {
    await expect(generateArtifact(BENCH_SPREADSHEET, 'docx' as ArtifactFormat)).rejects.toMatchObject({ code: 'unsupported_format' });
    await expect(generateArtifact({ kind: 'document', title: 'x', blocks: [{ type: 'script', text: 'alert(1)' }] }, 'docx')).rejects.toBeInstanceOf(ArtifactError);
    await expect(generateArtifact({ kind: 'document', title: 'x', blocks: [], macros: true }, 'docx')).rejects.toMatchObject({ code: 'invalid_spec' });
    await expect(generateArtifact({ kind: 'spreadsheet', sheets: [{ name: 's', columns: [{ header: 'a' }], rows: [['1', '2']] }] }, 'xlsx')).rejects.toMatchObject({ code: 'invalid_spec' });
  });

  it('the validator catches a broken file', async () => {
    const good = (await generateArtifact(BENCH_SPREADSHEET, 'xlsx')).bytes;
    expect((await validateArtifact('xlsx', good.slice(0, 500))).ok).toBe(false);
    expect((await validateArtifact('pdf', new TextEncoder().encode('not a pdf'))).ok).toBe(false);
    expect((await validateArtifact('docx', good)).ok).toBe(false); // a workbook is not a Word document
    expect((await validateArtifact('xlsx', good, { formulas: ['SUM(Z1:Z9)'] })).ok).toBe(false);
    expect((await validateArtifact('json', new Uint8Array(0))).ok).toBe(false);
  });
});
