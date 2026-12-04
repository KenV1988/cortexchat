import { AlignmentType, Document, Footer, Header, HeadingLevel, ImageRun, LevelFormat, Packer, PageNumber, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { renderChartSvg, resolveImage, svgToPng } from './chart.js';
import type { DocumentSpec } from './spec.js';

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3] as const;
/** Usable page width in points for A4 with 2.5 cm margins. */
const CONTENT_WIDTH_PT = 453;

function picture(png: { bytes: Uint8Array; width: number; height: number }): Paragraph {
  const width = Math.min(CONTENT_WIDTH_PT, png.width / 2);
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new ImageRun({ type: 'png', data: png.bytes, transformation: { width, height: (png.height / png.width) * width } })],
  });
}

const lines = (text: string) => text.split('\n').flatMap((line, i) => (i === 0 ? [new TextRun(line)] : [new TextRun({ text: line, break: 1 })]));

export async function generateDocx(spec: DocumentSpec): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const children: Array<Paragraph | Table> = [new Paragraph({ text: spec.title, heading: HeadingLevel.TITLE })];
  if (spec.author) children.push(new Paragraph({ children: [new TextRun({ text: spec.author, italics: true })] }));
  let listInstance = 0;
  for (const block of spec.blocks) {
    switch (block.type) {
      case 'heading':
        children.push(new Paragraph({ text: block.text, heading: HEADINGS[block.level - 1]! }));
        break;
      case 'paragraph':
        children.push(new Paragraph({ children: lines(block.text), spacing: { after: 160 } }));
        break;
      case 'list': {
        const instance = listInstance++;
        for (const item of block.items) {
          children.push(new Paragraph({ children: lines(item), ...(block.ordered ? { numbering: { reference: 'ordered', level: 0, instance } } : { bullet: { level: 0 } }) }));
        }
        break;
      }
      case 'table': {
        const width = { size: Math.floor(100 / block.columns.length), type: WidthType.PERCENTAGE };
        const row = (cells: string[], header: boolean) =>
          new TableRow({
            tableHeader: header,
            children: block.columns.map(
              (_, i) => new TableCell({ width, ...(header ? { shading: { fill: 'E5E7EB' } } : {}), children: [new Paragraph({ children: [new TextRun({ text: cells[i] ?? '', bold: header })] })] }),
            ),
          });
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [row(block.columns, true), ...block.rows.map((r) => row(r, false))] }));
        if (block.caption) children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: block.caption, italics: true, size: 18 })] }));
        children.push(new Paragraph({ text: '' }));
        break;
      }
      case 'image': {
        children.push(picture(await resolveImage(block)));
        if (block.caption) children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: block.caption, italics: true, size: 18 })] }));
        break;
      }
      case 'chart':
        children.push(picture(await svgToPng(renderChartSvg(block.chart))));
        break;
      case 'pageBreak':
        children.push(new Paragraph({ pageBreakBefore: true, text: '' }));
        break;
    }
  }
  const footerRuns: TextRun[] = [];
  if (spec.footer) footerRuns.push(new TextRun(spec.footer));
  if (spec.pageNumbers) footerRuns.push(new TextRun({ children: [spec.footer ? '   ' : '', PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES] }));
  const doc = new Document({
    creator: spec.author ?? 'cortexchat',
    title: spec.title,
    styles: {
      default: { document: { run: { font: 'Calibri', size: 22 } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', run: { size: 44, bold: true }, paragraph: { spacing: { after: 240 } } },
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 32, bold: true }, paragraph: { spacing: { before: 320, after: 120 } } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 26, bold: true }, paragraph: { spacing: { before: 240, after: 100 } } },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 22, bold: true }, paragraph: { spacing: { before: 200, after: 80 } } },
      ],
    },
    numbering: { config: [{ reference: 'ordered', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }] },
    sections: [
      {
        properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1417, right: 1417, bottom: 1417, left: 1417 } } },
        ...(spec.header ? { headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: spec.header, size: 18 })] })] }) } } : {}),
        ...(footerRuns.length ? { footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: footerRuns })] }) } } : {}),
        children,
      },
    ],
  });
  return { bytes: new Uint8Array(await Packer.toBuffer(doc)), warnings: [] };
}
