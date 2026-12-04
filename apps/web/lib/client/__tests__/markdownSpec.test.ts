import { describe, expect, it } from 'vitest';
import { artifactRequest, numberOf, parseMarkdown, plain, titleOf, toDocumentSpec, toPresentationSpec, toSpreadsheetSpec } from '../markdownSpec';

const SAMPLE = `# Quarterly report

Revenue **grew** in the *third* quarter. See [the site](https://example.com/q3 "title").

## Figures

| Item | Amount | Share |
| --- | ---: | --- |
| Hooldus | 1 234,50 | 40 % |
| Arendus | 800 | 60 % |

- first point
- second \`point\`

1. step one
2) step two

\`\`\`bash
systemctl stop worker
\`\`\`

---

Lõpp.`;

describe('parseMarkdown', () => {
  it('reads headings, paragraphs, tables, lists and code as blocks, in order', () => {
    const blocks = parseMarkdown(SAMPLE);
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'heading', 'table', 'list', 'list', 'paragraph', 'paragraph']);
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, text: 'Quarterly report' });
    expect(blocks[1]).toEqual({ type: 'paragraph', text: 'Revenue grew in the third quarter. See the site (https://example.com/q3).' });
    expect(blocks[2]).toEqual({ type: 'heading', level: 2, text: 'Figures' });
    expect(blocks[3]).toEqual({
      type: 'table',
      columns: ['Item', 'Amount', 'Share'],
      rows: [
        ['Hooldus', '1 234,50', '40 %'],
        ['Arendus', '800', '60 %'],
      ],
    });
    expect(blocks[4]).toEqual({ type: 'list', ordered: false, items: ['first point', 'second point'] });
    expect(blocks[5]).toEqual({ type: 'list', ordered: true, items: ['step one', 'step two'] });
    expect(blocks[6]).toEqual({ type: 'paragraph', text: 'systemctl stop worker' });
    expect(blocks[7]).toEqual({ type: 'paragraph', text: 'Lõpp.' });
  });

  it('caps heading depth at 3, joins wrapped lines, and handles Windows line endings', () => {
    expect(parseMarkdown('##### Deep\r\nline one\r\nline two\r\n\r\nnext')).toEqual([
      { type: 'heading', level: 3, text: 'Deep' },
      { type: 'paragraph', text: 'line one line two' },
      { type: 'paragraph', text: 'next' },
    ]);
  });

  it('a line with pipes but no divider under it is text, not a table', () => {
    expect(parseMarkdown('| not | a table |\nplain text')).toEqual([{ type: 'paragraph', text: '| not | a table | plain text' }]);
  });

  it('keeps an escaped pipe inside a cell and cuts rows to the header width', () => {
    const [table] = parseMarkdown('| a | b |\n|---|---|\n| x \\| y | 2 | extra |');
    expect(table).toEqual({ type: 'table', columns: ['a', 'b'], rows: [['x | y', '2']] });
  });

  it('adds nothing: empty input gives no blocks, and an unclosed code fence keeps its text', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('   \n\n')).toEqual([]);
    expect(parseMarkdown('```\nleft open')).toEqual([{ type: 'paragraph', text: 'left open' }]);
  });

  it('plain() removes inline marks and keeps link addresses; pictures keep only their description', () => {
    expect(plain('**bold** and __bold__, *it* and _it_, `code`, ~~gone~~')).toBe('bold and bold, it and it, code, gone');
    expect(plain('![chart](http://x/y.png)')).toBe('chart');
    expect(plain('snake_case_name stays')).toBe('snake_case_name stays');
    // Regression: spaced asterisks are arithmetic, not emphasis — they used to be deleted ("2  3  4").
    expect(plain('2 * 3 * 4')).toBe('2 * 3 * 4');
    expect(plain('a _ b _ c')).toBe('a _ b _ c');
    expect(plain('*a* and *b c*')).toBe('a and b c');
  });
});

describe('titleOf', () => {
  it('is the first heading, else the first words, else the fallback', () => {
    expect(titleOf(SAMPLE)).toBe('Quarterly report');
    expect(titleOf('one two three four five six seven eight nine ten')).toBe('one two three four five six seven eight');
    expect(titleOf('')).toBe('Document');
    expect(titleOf('', 'Fail')).toBe('Fail');
    expect(titleOf(`# ${'x'.repeat(300)}`)).toHaveLength(120);
  });
});

describe('numberOf', () => {
  it('reads a cell that is nothing but a number, in Estonian and English notation', () => {
    expect(numberOf('800')).toBe(800);
    expect(numberOf('-12')).toBe(-12);
    expect(numberOf('12,5')).toBe(12.5); // Estonian decimal comma
    expect(numberOf('1 234,50')).toBe(1234.5); // Estonian: space thousands, comma decimal
    expect(numberOf('1 234,50')).toBe(1234.5); // non-breaking space
    expect(numberOf('1.234,50')).toBe(1234.5);
    expect(numberOf('1,234.50')).toBe(1234.5); // English
    expect(numberOf('1,234,567.5')).toBe(1234567.5);
    expect(numberOf('3.14')).toBe(3.14);
    expect(numberOf('€ 40')).toBe(40);
    expect(numberOf('$1,000.00')).toBe(1000);
    expect(numberOf('1,234,567')).toBe(1234567); // the same mark twice can only be grouping
    expect(numberOf('1.234.567')).toBe(1234567);
    expect(numberOf('\u22125')).toBe(-5); // typographic minus
    expect(numberOf('0,5')).toBe(0.5);
    expect(numberOf('1234,567')).toBe(1234.567); // four digits before the comma: not grouping
  });

  it('keeps a cell as text when it could mean two different amounts', () => {
    // "1,234" is 1234 in English notation and 1.234 in Estonian; "1.234" the other way round.
    // A silent guess could be wrong by a factor of a thousand, so neither is converted.
    for (const cell of ['1,234', '1.234', '12,345', '123.456', '-1,234', '€ 1,234']) expect(numberOf(cell), cell).toBeUndefined();
    // A percentage is not the bare number: "40 %" must not be summed as 40.
    for (const cell of ['40 %', '12,5%']) expect(numberOf(cell), cell).toBeUndefined();
    // Marks that fit neither notation.
    for (const cell of ['1,23,456.7', '12.34,56.7', '1.234,5,6', '5.', '5,']) expect(numberOf(cell), cell).toBeUndefined();
  });

  it('leaves a table column with an ambiguous amount as text, with no total', () => {
    const spec = toSpreadsheetSpec('T', '| Item | Amount |\n| --- | --- |\n| A | 1,234 |\n| B | 500 |')!;
    expect(spec.sheets[0]!.rows[0]![1]).toBe('1,234');
    expect(JSON.stringify(spec.sheets[0])).not.toContain('sum');
  });

  it('refuses anything that is not purely a number rather than guessing', () => {
    for (const cell of ['', ' ', 'abc', '12 kg', '2024-01-05', '10:30', '1.2.3', '1,2,3', '1e5', '+5', '--5', '.', ',', 'N/A', '12a', '(40)']) {
      expect(numberOf(cell), JSON.stringify(cell)).toBeUndefined();
    }
  });
});

describe('toDocumentSpec', () => {
  it('carries headings, lists and tables over as real blocks and adds no content', () => {
    const spec = toDocumentSpec('Quarterly report', SAMPLE);
    expect(spec.kind).toBe('document');
    expect(spec.title).toBe('Quarterly report');
    expect(spec.blocks).toEqual(parseMarkdown(SAMPLE));
  });

  it('bounds what it passes on and never leaves a column header empty', () => {
    const spec = toDocumentSpec('', `| | b |\n|---|---|\n| 1 | 2 |\n\n${'x'.repeat(30_000)}`);
    expect(spec.title).toBe('Document');
    expect(spec.blocks[0]).toEqual({ type: 'table', columns: [' ', 'b'], rows: [['1', '2']] });
    expect((spec.blocks[1] as { text: string }).text).toHaveLength(20_000);
    expect(toDocumentSpec('t'.repeat(900), 'x').title).toHaveLength(500);
  });
});

describe('toSpreadsheetSpec', () => {
  it('types all-number columns as numbers, totals them with a formula, and leaves text columns alone', () => {
    const spec = toSpreadsheetSpec('Figures', SAMPLE)!;
    expect(spec.sheets).toHaveLength(1);
    const sheet = spec.sheets[0]!;
    expect(sheet.name).toBe('Data');
    expect(sheet.columns).toEqual([
      { header: 'Item', type: 'text' },
      { header: 'Amount', type: 'number' },
      { header: 'Share', type: 'text' }, // percentages are kept as written: "40 %" is not the number 40
    ]);
    expect(sheet.rows.map((r) => [r[0], r[1]])).toEqual([
      ['Hooldus', 1234.5],
      ['Arendus', 800],
    ]);
    expect(sheet.rows.map((r) => String(r[2]).replace(/\s/g, ''))).toEqual(['40%', '60%']);
    expect(sheet.totals).toEqual({ label: 'Total', columns: { Amount: 'sum' } });
  });

  it('a column with one non-number stays text and gets no total; empty number cells stay empty', () => {
    const spec = toSpreadsheetSpec('t', '| a | b | c |\n|---|---|---|\n| 1 | x | 5 |\n| 2 | 3 |  |\n|  | 4 | 6 |')!;
    const sheet = spec.sheets[0]!;
    expect(sheet.columns.map((c) => c.type)).toEqual(['number', 'text', 'number']);
    expect(sheet.rows).toEqual([
      [1, 'x', 5],
      [2, '3', null],
      [null, '4', 6],
    ]);
    expect(sheet.totals!.columns).toEqual({ a: 'sum', c: 'sum' });
  });

  it('makes one sheet per table, names empty and repeated headers apart, and totals nothing in a text-only table', () => {
    const spec = toSpreadsheetSpec('t', '| name | name |  |\n|---|---|---|\n| a | b | c |\n\ntext\n\n| n |\n|---|\n| 1 |')!;
    expect(spec.sheets.map((s) => s.name)).toEqual(['Table 1', 'Table 2']);
    expect(spec.sheets[0]!.columns.map((c) => c.header)).toEqual(['name', 'name (2)', 'Column 3']);
    expect(spec.sheets[0]!.totals).toBeUndefined();
    expect(spec.sheets[1]!.rows).toEqual([[1]]);
  });

  it('a table with no rows has no number column, and text without a table gives no spreadsheet', () => {
    const empty = toSpreadsheetSpec('t', '| a | b |\n|---|---|')!;
    expect(empty.sheets[0]!.columns.map((c) => c.type)).toEqual(['text', 'text']);
    expect(empty.sheets[0]!.rows).toEqual([]);
    expect(toSpreadsheetSpec('t', '# Only text\n\nNo table here.')).toBeUndefined();
  });
});

describe('toPresentationSpec', () => {
  it('makes a slide per heading: text becomes bullets, a table its own slide', () => {
    const spec = toPresentationSpec('Deck', SAMPLE);
    expect(spec.kind).toBe('presentation');
    expect(spec.slides.map((s) => [s.layout, s.title])).toEqual([
      ['content', 'Quarterly report'],
      ['table', 'Figures'],
      ['content', 'Figures'],
    ]);
    expect(spec.slides[0]).toMatchObject({ bullets: ['Revenue grew in the third quarter.', 'See the site (https://example.com/q3).'] });
    expect(spec.slides[1]).toMatchObject({ columns: ['Item', 'Amount', 'Share'], rows: [['Hooldus', '1 234,50', '40 %'], ['Arendus', '800', '60 %']] });
    expect(spec.slides[2]).toMatchObject({ bullets: ['first point', 'second point', 'step one', 'step two', 'systemctl stop worker', 'Lõpp.'] });
  });

  it('splits more than eight bullets over several slides and loses none', () => {
    const items = Array.from({ length: 19 }, (_, i) => `- item ${i + 1}`).join('\n');
    const spec = toPresentationSpec('Deck', `# Long\n\n${items}`);
    expect(spec.slides.map((s) => (s.layout === 'content' ? s.bullets.length : 0))).toEqual([8, 8, 3]);
    expect(spec.slides.flatMap((s) => (s.layout === 'content' ? s.bullets : []))).toEqual(Array.from({ length: 19 }, (_, i) => `item ${i + 1}`));
  });

  it('text before any heading goes under the given title; a heading with nothing under it makes no slide', () => {
    expect(toPresentationSpec('Deck', 'Just a sentence.').slides).toEqual([{ layout: 'content', title: 'Deck', bullets: ['Just a sentence.'] }]);
    expect(toPresentationSpec('Deck', '# Only a heading').slides).toEqual([]);
  });
});

describe('artifactRequest', () => {
  it('builds the request for each format with a safe file name', () => {
    const docx = artifactRequest('docx', SAMPLE);
    expect(docx).toMatchObject({ filename: 'Quarterly report.docx', format: 'docx', spec: { kind: 'document', title: 'Quarterly report' } });
    expect(artifactRequest('pdf', SAMPLE)).toMatchObject({ filename: 'Quarterly report.pdf', spec: { kind: 'document' } });
    expect(artifactRequest('xlsx', SAMPLE)).toMatchObject({ filename: 'Quarterly report.xlsx', spec: { kind: 'spreadsheet' } });
    expect(artifactRequest('pptx', SAMPLE)).toMatchObject({ filename: 'Quarterly report.pptx', spec: { kind: 'presentation' } });
    const named = artifactRequest('md', 'text', '  ../..\\evil:name?*<>|"  ');
    expect('filename' in named && named.filename).toBe('.. .. evil name.md');
    const long = artifactRequest('txt', 'text', 'n'.repeat(300));
    expect('filename' in long && long.filename).toHaveLength(84);
  });

  it('says why text cannot become a file instead of making an empty one', () => {
    expect(artifactRequest('docx', '   ')).toEqual({ error: 'There is no text to make a file from.' });
    expect(artifactRequest('xlsx', '# Heading\n\nNo table.')).toEqual({ error: 'An Excel file needs a table, and this text contains none.' });
    expect(artifactRequest('pptx', '# Only a heading')).toEqual({ error: 'There is nothing to put on a slide.' });
  });

  it('a title made only of characters a file name cannot hold falls back to a plain name', () => {
    const request = artifactRequest('docx', 'text', '???');
    expect('filename' in request && request.filename).toBe('Document.docx');
  });
});
