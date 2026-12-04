import { renderChartSvg, resolveImage, svgToPng } from './chart.js';
import { generateDocx } from './docx.js';
import { extensionFor } from './names.js';
import { generatePdf, type PdfOptions } from './pdf.js';
import { generatePptx } from './pptx.js';
import { ArtifactError, FORMATS_BY_KIND, MIME_BY_FORMAT, parseSpec, type ArtifactFormat, type ArtifactSpec } from './spec.js';
import { documentToHtml, documentToMarkdown, documentToText, renderTextSpec } from './text.js';
import { generateCsv, generateXlsx } from './xlsx.js';
import { generateZip, type ZipEntry } from './zip.js';

export interface GeneratedArtifact {
  bytes: Uint8Array;
  mime: string;
  extension: string;
  /** What could not be carried into this format, in plain words. Shown to the user. */
  warnings: string[];
}

export interface GenerateContext {
  /** For a ZIP: returns the stored file of an artifact that was generated before, or undefined when there is none. */
  resolveArtifact?(id: string): Promise<ZipEntry | undefined> | ZipEntry | undefined;
  /** Title for text formats that carry one (an HTML page). */
  title?: string;
  /** For a CSV of a workbook: which sheet. Default: the first. */
  sheet?: string;
  pdf?: PdfOptions;
}

/** Largest file this package will hand back. */
export const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024;

const utf8 = (text: string) => new TextEncoder().encode(text);

/**
 * Renders a specification into a real file. The specification is validated
 * first; a format that does not fit the kind of specification is refused
 * rather than approximated.
 */
export async function generateArtifact(rawSpec: unknown, format: ArtifactFormat, ctx: GenerateContext = {}): Promise<GeneratedArtifact> {
  const spec: ArtifactSpec = parseSpec(rawSpec);
  if (!FORMATS_BY_KIND[spec.kind].includes(format)) {
    throw new ArtifactError(`A ${spec.kind} cannot be written as ${format}. Possible formats: ${FORMATS_BY_KIND[spec.kind].join(', ')}.`, 'unsupported_format');
  }
  let bytes: Uint8Array;
  let warnings: string[] = [];
  let language: string | undefined;
  switch (spec.kind) {
    case 'document': {
      if (format === 'docx') ({ bytes, warnings } = await generateDocx(spec));
      else if (format === 'pdf') ({ bytes, warnings } = await generatePdf(spec, ctx.pdf));
      else {
        const rendered =
          format === 'md'
            ? documentToMarkdown(spec)
            : format === 'txt'
              ? documentToText(spec)
              : await documentToHtml(spec, async (block) => `data:image/png;base64,${Buffer.from((await resolveImage(block)).bytes).toString('base64')}`);
        bytes = utf8(rendered.text);
        warnings = rendered.warnings;
      }
      break;
    }
    case 'spreadsheet': {
      if (format === 'xlsx') ({ bytes, warnings } = generateXlsx(spec));
      else {
        const csv = generateCsv(spec, ctx.sheet);
        // A byte-order mark makes Excel read UTF-8 (õ ä ö ü) correctly.
        bytes = utf8(`\ufeff${csv.text}`);
        warnings = csv.warnings;
      }
      break;
    }
    case 'presentation':
      ({ bytes, warnings } = await generatePptx(spec));
      break;
    case 'text': {
      const rendered = renderTextSpec(spec, format as 'md' | 'txt' | 'csv' | 'json' | 'html' | 'code', ctx.title ?? 'Document');
      bytes = utf8(rendered.text);
      warnings = rendered.warnings;
      language = spec.language;
      break;
    }
    case 'chart': {
      const svg = renderChartSvg(spec.chart);
      bytes = format === 'svg' ? utf8(svg) : (await svgToPng(svg)).bytes;
      break;
    }
    case 'zip': {
      if (!ctx.resolveArtifact) throw new ArtifactError('An archive can only be built from stored files.', 'invalid_spec');
      const entries: ZipEntry[] = [];
      for (const id of new Set(spec.artifactIds)) {
        const entry = await ctx.resolveArtifact(id);
        if (!entry) throw new ArtifactError(`The file "${id}" does not exist (or is not ready) and cannot be added to the archive.`, 'not_found');
        entries.push(entry);
      }
      bytes = generateZip(entries).bytes;
      break;
    }
  }
  if (bytes.length > MAX_ARTIFACT_BYTES) throw new ArtifactError('The generated file is larger than 100 MB.', 'too_large');
  return { bytes, mime: MIME_BY_FORMAT[format], extension: extensionFor(format, language), warnings };
}
