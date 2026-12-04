import { z } from 'zod';

/**
 * What a generated file is made from. A model (or the user interface)
 * supplies one of these specifications; the application validates it and
 * renders a real file. Nothing in a specification is code: no scripts, no
 * macros, no expressions beyond spreadsheet formulas that pass the formula
 * guard.
 */

export const ARTIFACT_FORMATS = ['docx', 'xlsx', 'pptx', 'pdf', 'md', 'txt', 'csv', 'json', 'html', 'code', 'zip', 'svg', 'png'] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];

const shortText = z.string().max(500);
const cellText = z.string().max(4000);

export const chartSpecSchema = z
  .object({
    type: z.enum(['bar', 'line', 'pie']),
    title: shortText.optional(),
    categories: z.array(z.string().max(120)).min(1).max(60),
    series: z
      .array(z.object({ name: z.string().max(120), values: z.array(z.number().finite()).min(1).max(60) }).strict())
      .min(1)
      .max(8),
  })
  .strict()
  .superRefine((chart, ctx) => {
    for (const s of chart.series) if (s.values.length !== chart.categories.length) ctx.addIssue({ code: 'custom', message: `series "${s.name}" has ${s.values.length} values for ${chart.categories.length} categories` });
    if (chart.type === 'pie' && chart.series[0]!.values.some((v) => v < 0)) ctx.addIssue({ code: 'custom', message: 'a pie chart cannot show negative values' });
  });
export type ChartSpec = z.infer<typeof chartSpecSchema>;

const tableShape = { columns: z.array(cellText).min(1).max(30), rows: z.array(z.array(cellText).max(30)).max(2000), caption: shortText.optional() };

const imageBlock = z
  .object({
    type: z.literal('image'),
    /** PNG bytes, base64. */
    pngBase64: z.string().max(8_000_000).optional(),
    /** Or an SVG drawing (no scripts, no external references). */
    svg: z.string().max(400_000).optional(),
    caption: shortText.optional(),
  })
  .strict()
  .refine((b) => (b.pngBase64 === undefined) !== (b.svg === undefined), 'give exactly one of pngBase64 and svg');

export const documentBlockSchema = z.union([
  z.object({ type: z.literal('heading'), level: z.number().int().min(1).max(3), text: shortText.min(1) }).strict(),
  z.object({ type: z.literal('paragraph'), text: z.string().max(20_000) }).strict(),
  z.object({ type: z.literal('list'), ordered: z.boolean().default(false), items: z.array(z.string().max(4000)).min(1).max(500) }).strict(),
  z.object({ type: z.literal('table'), ...tableShape }).strict(),
  imageBlock,
  z.object({ type: z.literal('chart'), chart: chartSpecSchema }).strict(),
  z.object({ type: z.literal('pageBreak') }).strict(),
]);
export type DocumentSpecBlock = z.infer<typeof documentBlockSchema>;

export const documentSpecSchema = z
  .object({
    kind: z.literal('document'),
    title: shortText.min(1),
    author: shortText.optional(),
    header: shortText.optional(),
    footer: shortText.optional(),
    pageNumbers: z.boolean().default(true),
    blocks: z.array(documentBlockSchema).max(3000),
  })
  .strict();
export type DocumentSpec = z.infer<typeof documentSpecSchema>;

export const COLUMN_TYPES = ['text', 'number', 'integer', 'currency', 'percent', 'date', 'boolean'] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

const cellSchema = z.union([z.string().max(8000), z.number().finite(), z.boolean(), z.null(), z.object({ formula: z.string().min(1).max(1000) }).strict()]);
export type SpreadsheetCell = z.infer<typeof cellSchema>;

const columnSchema = z
  .object({
    header: z.string().min(1).max(200),
    type: z.enum(COLUMN_TYPES).default('text'),
    /** Width in characters. */
    width: z.number().min(2).max(120).optional(),
    /** Allowed values, offered as a drop-down list in the column. */
    validationList: z.array(z.string().min(1).max(60).regex(/^[^,"]+$/, 'list values cannot contain commas or quotes')).min(1).max(40).optional(),
  })
  .strict();

const sheetSchema = z
  .object({
    name: z.string().min(1).max(100),
    columns: z.array(columnSchema).min(1).max(100),
    rows: z.array(z.array(cellSchema).max(100)).max(50_000),
    /** A last row of real formulas: for each named column, SUM, AVERAGE or COUNT over the data rows. */
    totals: z.object({ label: z.string().max(60).default('Total'), columns: z.record(z.string(), z.enum(['sum', 'average', 'count'])) }).strict().optional(),
    filter: z.boolean().default(false),
    freezeHeader: z.boolean().default(true),
  })
  .strict()
  .superRefine((sheet, ctx) => {
    sheet.rows.forEach((row, i) => {
      if (row.length > sheet.columns.length) ctx.addIssue({ code: 'custom', message: `row ${i + 1} has more cells than there are columns` });
    });
    const headers = new Set(sheet.columns.map((c) => c.header));
    for (const name of Object.keys(sheet.totals?.columns ?? {})) if (!headers.has(name)) ctx.addIssue({ code: 'custom', message: `totals name an unknown column "${name}"` });
    for (const c of sheet.columns) if (c.validationList && c.validationList.join(',').length > 250) ctx.addIssue({ code: 'custom', message: `the value list of "${c.header}" is longer than a spreadsheet allows (250 characters)` });
  });
export type SheetSpec = z.infer<typeof sheetSchema>;

export const spreadsheetSpecSchema = z
  .object({
    kind: z.literal('spreadsheet'),
    title: shortText.optional(),
    /** Symbol written after currency values. */
    currency: z.string().max(4).regex(/^[^"\\[\]]*$/).default('€'),
    sheets: z.array(sheetSchema).min(1).max(30),
  })
  .strict();
export type SpreadsheetSpec = z.infer<typeof spreadsheetSpecSchema>;

const notes = z.string().max(5000).optional();
const slideTitle = shortText.min(1);
export const slideSchema = z.union([
  z.object({ layout: z.literal('title'), title: slideTitle, subtitle: shortText.optional(), notes }).strict(),
  z.object({ layout: z.literal('content'), title: slideTitle, bullets: z.array(z.string().max(600)).min(1).max(12), notes }).strict(),
  z.object({ layout: z.literal('table'), title: slideTitle, columns: z.array(cellText).min(1).max(10), rows: z.array(z.array(cellText).max(10)).max(20), notes }).strict(),
  z.object({ layout: z.literal('chart'), title: slideTitle, chart: chartSpecSchema, notes }).strict(),
  z.object({ layout: z.literal('image'), title: slideTitle, pngBase64: z.string().max(8_000_000).optional(), svg: z.string().max(400_000).optional(), caption: shortText.optional(), notes }).strict().refine((s) => (s.pngBase64 === undefined) !== (s.svg === undefined), 'give exactly one of pngBase64 and svg'),
]);
export type SlideSpec = z.infer<typeof slideSchema>;

export const presentationSpecSchema = z
  .object({
    kind: z.literal('presentation'),
    title: shortText.min(1),
    subtitle: shortText.optional(),
    author: shortText.optional(),
    slides: z.array(slideSchema).max(200),
  })
  .strict();
export type PresentationSpec = z.infer<typeof presentationSpecSchema>;

export const textSpecSchema = z
  .object({
    kind: z.literal('text'),
    content: z.string().max(5_000_000),
    /** For source code: the language, used only for the file extension. */
    language: z.string().max(30).regex(/^[a-z0-9+#.-]*$/i).optional(),
  })
  .strict();
export type TextSpec = z.infer<typeof textSpecSchema>;

export const chartArtifactSpecSchema = z.object({ kind: z.literal('chart'), chart: chartSpecSchema }).strict();
export type ChartArtifactSpec = z.infer<typeof chartArtifactSpecSchema>;

/** An archive of files that were generated before. Only artifacts named here are included. */
export const zipSpecSchema = z.object({ kind: z.literal('zip'), artifactIds: z.array(z.string().min(1).max(100)).min(1).max(200) }).strict();
export type ZipSpec = z.infer<typeof zipSpecSchema>;

export const artifactSpecSchema = z.union([documentSpecSchema, spreadsheetSpecSchema, presentationSpecSchema, textSpecSchema, chartArtifactSpecSchema, zipSpecSchema]);
export type ArtifactSpec = z.infer<typeof artifactSpecSchema>;
/** A specification as written by a caller: fields with defaults may be left out. */
export type ArtifactSpecInput = z.input<typeof artifactSpecSchema>;

/** Which file formats each kind of specification can be rendered to. */
export const FORMATS_BY_KIND: Record<ArtifactSpec['kind'], readonly ArtifactFormat[]> = {
  document: ['docx', 'pdf', 'md', 'html', 'txt'],
  spreadsheet: ['xlsx', 'csv'],
  presentation: ['pptx'],
  text: ['md', 'txt', 'csv', 'json', 'html', 'code'],
  chart: ['svg', 'png'],
  zip: ['zip'],
};

export const MIME_BY_FORMAT: Record<ArtifactFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  code: 'text/plain; charset=utf-8',
  zip: 'application/zip',
  svg: 'image/svg+xml',
  png: 'image/png',
};

export class ArtifactError extends Error {
  constructor(
    message: string,
    /** 'invalid_spec' | 'unsupported_format' | 'unsafe_formula' | 'unsafe_content' | 'too_large' | 'not_found' | 'exists' | 'outside_storage' */
    readonly code: string,
  ) {
    super(message);
    this.name = 'ArtifactError';
  }
}

/** Parses a specification, with a readable message when it does not fit. */
export function parseSpec(raw: unknown): ArtifactSpec {
  const parsed = artifactSpecSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues
    .slice(0, 6)
    .map((i) => `${i.path.join('.') || '(specification)'}: ${i.message}`)
    .join('; ');
  throw new ArtifactError(`The file specification is not valid: ${issues}`, 'invalid_spec');
}
