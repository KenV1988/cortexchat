export * from './spec.js';
export { extensionFor, safeFilename } from './names.js';
export { CHART_COLORS, assertSafeSvg, niceTicks, normalizePng, renderChartSvg, resolveImage, svgToPng } from './chart.js';
export type { PngImage } from './chart.js';
export { checkFormula, columnLetter, csvSafe, dateSerial, generateCsv, generateXlsx, safeSheetNames } from './xlsx.js';
export { generateDocx } from './docx.js';
export { generatePptx } from './pptx.js';
export { findSystemFont, generatePdf, outsideWinAnsi } from './pdf.js';
export type { PdfOptions } from './pdf.js';
export { htmlPage, sanitizeHtmlFragment } from './html.js';
export type { SanitizeResult } from './html.js';
export { documentToHtml, documentToMarkdown, documentToText, renderTextSpec } from './text.js';
export { MAX_ZIP_BYTES, generateZip, safeEntryName } from './zip.js';
export type { ZipEntry } from './zip.js';
export { MAX_ARTIFACT_BYTES, generateArtifact } from './generate.js';
export type { GenerateContext, GeneratedArtifact } from './generate.js';
export { readPdfText, validateArtifact } from './validate.js';
export type { ValidationCheck, ValidationExpectation, ValidationResult } from './validate.js';
export * from './analysis/index.js';
export { ArtifactStore, expectationFor } from './store.js';
export type { Artifact, ArtifactStoreOptions, CreateArtifactInput, PictureRecordInput, StorePictureInput } from './store.js';
export { PICTURE_SPEC_KIND, isPictureSpec, validatePicture } from './pictures.js';
export type { PictureSpec } from './pictures.js';
export { ARTIFACT_ACCEPTANCE, runArtifactBenchmark } from './benchmark/run.js';
export type { ArtifactBenchmarkResult } from './benchmark/run.js';
export {
  REVISABLE_KINDS,
  REVISION_PROMPT_START,
  asksForChange,
  describeSpecChanges,
  extractSpecJson,
  formulaCellCount,
  isRevisableFormat,
  mostRecentCandidate,
  newLiteralNumbers,
  resolveRevisionTarget,
  restorePictures,
  revisionInstructions,
  validateRevisedSpec,
  withoutPictures,
} from './revision.js';
export type { RevisionCandidate, RevisionTarget, SpecChange, SpecPart } from './revision.js';
