import { existsSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { renderChartSvg, resolveImage, svgToPng } from './chart.js';
import type { DocumentSpec } from './spec.js';

/** Characters the standard PDF fonts can show (Windows-1252). Estonian õ ä ö ü š ž are all in it. */
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
export function outsideWinAnsi(text: string): string[] {
  const missing = new Set<string>();
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0x0a || code === 0x0d || code === 0x09) continue;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.includes(ch)) continue;
    missing.add(ch);
  }
  return [...missing];
}

/** Fonts already on the computer that cover far more than Windows-1252. Nothing is ever downloaded. */
const SYSTEM_FONTS: Array<{ regular: string; bold: string }> = [
  { regular: 'C:\\Windows\\Fonts\\arial.ttf', bold: 'C:\\Windows\\Fonts\\arialbd.ttf' },
  { regular: 'C:\\Windows\\Fonts\\segoeui.ttf', bold: 'C:\\Windows\\Fonts\\segoeuib.ttf' },
  { regular: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', bold: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' },
  { regular: '/usr/share/fonts/dejavu/DejaVuSans.ttf', bold: '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf' },
  { regular: '/usr/share/fonts/TTF/DejaVuSans.ttf', bold: '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf' },
  { regular: '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', bold: '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf' },
  { regular: '/Library/Fonts/Arial Unicode.ttf', bold: '/Library/Fonts/Arial Unicode.ttf' },
  { regular: '/System/Library/Fonts/Supplemental/Arial.ttf', bold: '/System/Library/Fonts/Supplemental/Arial Bold.ttf' },
];

export function findSystemFont(candidates = SYSTEM_FONTS): { regular: string; bold: string } | undefined {
  for (const f of candidates) if (existsSync(f.regular)) return { regular: f.regular, bold: existsSync(f.bold) ? f.bold : f.regular };
  return undefined;
}

function allText(spec: DocumentSpec): string {
  const parts = [spec.title, spec.author ?? '', spec.header ?? '', spec.footer ?? ''];
  for (const b of spec.blocks) {
    if (b.type === 'heading' || b.type === 'paragraph') parts.push(b.text);
    else if (b.type === 'list') parts.push(...b.items);
    else if (b.type === 'table') parts.push(...b.columns, ...b.rows.flat(), b.caption ?? '');
    else if (b.type === 'image') parts.push(b.caption ?? '');
  }
  return parts.join('\n');
}

export interface PdfOptions {
  /** For tests: where to look for fonts instead of the usual system locations. */
  fontCandidates?: Array<{ regular: string; bold: string }>;
}

export async function generatePdf(spec: DocumentSpec, options: PdfOptions = {}): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const warnings: string[] = [];
  const margin = 56;
  const doc = new PDFDocument({ size: 'A4', margins: { top: margin + 14, bottom: margin + 14, left: margin, right: margin }, bufferPages: true, info: { Title: spec.title, Author: spec.author ?? 'cortexchat', Creator: 'cortexchat' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });

  let regular = 'Helvetica';
  let bold = 'Helvetica-Bold';
  const missing = outsideWinAnsi(allText(spec));
  if (missing.length) {
    const font = findSystemFont(options.fontCandidates);
    if (font) {
      doc.registerFont('body', font.regular);
      doc.registerFont('body-bold', font.bold);
      regular = 'body';
      bold = 'body-bold';
    } else {
      warnings.push(`no font covering these characters was found on this computer, so they are not rendered correctly in the PDF: ${missing.slice(0, 30).join(' ')}`);
    }
  }
  const width = doc.page.width - margin * 2;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };

  doc.font(bold).fontSize(22).text(spec.title, { width });
  if (spec.author) doc.moveDown(0.2).font(regular).fontSize(10).fillColor('#4b5563').text(spec.author, { width }).fillColor('#000000');
  doc.moveDown(0.8);

  const drawImage = (png: { bytes: Uint8Array; width: number; height: number }, caption?: string) => {
    const w = Math.min(width, png.width / 2);
    const h = (png.height / png.width) * w;
    ensure(h + 20);
    doc.image(Buffer.from(png.bytes), margin + (width - w) / 2, doc.y, { width: w });
    doc.y += h + 6;
    if (caption) doc.font(regular).fontSize(9).fillColor('#4b5563').text(caption, margin, doc.y, { width, align: 'center' }).fillColor('#000000');
    doc.moveDown(0.6);
  };

  for (const block of spec.blocks) {
    doc.x = margin;
    switch (block.type) {
      case 'heading': {
        const size = [16, 13, 11][block.level - 1]!;
        ensure(size * 3);
        doc.moveDown(0.4).font(bold).fontSize(size).text(block.text, { width }).moveDown(0.3);
        break;
      }
      case 'paragraph':
        doc.font(regular).fontSize(10.5).text(block.text, { width, align: 'left', lineGap: 2 }).moveDown(0.6);
        break;
      case 'list':
        doc.font(regular).fontSize(10.5);
        block.items.forEach((item, i) => {
          const marker = block.ordered ? `${i + 1}.` : '•';
          ensure(doc.heightOfString(item, { width: width - 22 }) );
          const y = doc.y;
          doc.text(marker, margin, y, { width: 18, lineBreak: false });
          doc.text(item, margin + 22, y, { width: width - 22, lineGap: 2 });
        });
        doc.moveDown(0.6);
        break;
      case 'table': {
        const n = block.columns.length;
        const colW = width / n;
        const pad = 4;
        const drawRow = (cells: string[], header: boolean) => {
          doc.font(header ? bold : regular).fontSize(9);
          const texts = block.columns.map((_, i) => cells[i] ?? '');
          const h = Math.max(...texts.map((t) => doc.heightOfString(t || ' ', { width: colW - pad * 2 }))) + pad * 2;
          if (doc.y + h > bottom()) {
            doc.addPage();
            if (!header) drawRow(block.columns, true);
            doc.font(header ? bold : regular).fontSize(9);
          }
          const y = doc.y;
          if (header) doc.rect(margin, y, width, h).fill('#e5e7eb').fillColor('#000000');
          texts.forEach((t, i) => {
            doc.rect(margin + colW * i, y, colW, h).lineWidth(0.5).strokeColor('#9ca3af').stroke();
            doc.fillColor('#000000').text(t, margin + colW * i + pad, y + pad, { width: colW - pad * 2 });
          });
          doc.y = y + h;
        };
        ensure(40);
        drawRow(block.columns, true);
        for (const row of block.rows) drawRow(row, false);
        doc.x = margin;
        if (block.caption) doc.moveDown(0.3).font(regular).fontSize(9).fillColor('#4b5563').text(block.caption, margin, doc.y, { width, align: 'center' }).fillColor('#000000');
        doc.moveDown(0.8);
        break;
      }
      case 'image':
        drawImage(await resolveImage(block), block.caption);
        break;
      case 'chart':
        drawImage(await svgToPng(renderChartSvg(block.chart)));
        break;
      case 'pageBreak':
        doc.addPage();
        break;
    }
  }

  // Header and footer on every page, written after the content so the page count is known.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const saved = { top: doc.page.margins.top, bottom: doc.page.margins.bottom };
    doc.page.margins.top = 0;
    doc.page.margins.bottom = 0;
    doc.font(regular).fontSize(8).fillColor('#6b7280');
    if (spec.header) doc.text(spec.header, margin, 30, { width, align: 'right', lineBreak: false });
    const footer = [spec.footer, spec.pageNumbers ? `${i + 1} / ${range.count}` : undefined].filter(Boolean).join('   ·   ');
    if (footer) doc.text(footer, margin, doc.page.height - 40, { width, align: 'center', lineBreak: false });
    doc.fillColor('#000000');
    doc.page.margins.top = saved.top;
    doc.page.margins.bottom = saved.bottom;
  }
  doc.end();
  await done;
  return { bytes: new Uint8Array(Buffer.concat(chunks)), warnings };
}
