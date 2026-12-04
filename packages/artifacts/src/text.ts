import { renderChartSvg } from './chart.js';
import { htmlPage, sanitizeHtmlFragment } from './html.js';
import { ArtifactError, type ChartSpec, type DocumentSpec, type TextSpec } from './spec.js';
import { csvSafe } from './xlsx.js';
import { htmlEscape } from './xml.js';

const mdCell = (text: string) => text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');

function chartRows(chart: ChartSpec): { columns: string[]; rows: string[][] } {
  return { columns: ['', ...chart.series.map((s) => s.name)], rows: chart.categories.map((c, i) => [c, ...chart.series.map((s) => String(s.values[i]))]) };
}

function mdTable(columns: string[], rows: string[][]): string {
  return [`| ${columns.map(mdCell).join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${columns.map((_, i) => mdCell(r[i] ?? '')).join(' | ')} |`)].join('\n');
}

export function documentToMarkdown(spec: DocumentSpec): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const out: string[] = [`# ${spec.title}`];
  if (spec.author) out.push(`*${spec.author}*`);
  for (const b of spec.blocks) {
    switch (b.type) {
      case 'heading':
        out.push(`${'#'.repeat(b.level + 1)} ${b.text}`);
        break;
      case 'paragraph':
        out.push(b.text);
        break;
      case 'list':
        out.push(b.items.map((item, i) => `${b.ordered ? `${i + 1}.` : '-'} ${item.replace(/\n/g, '\n   ')}`).join('\n'));
        break;
      case 'table':
        out.push(mdTable(b.columns, b.rows) + (b.caption ? `\n\n*${b.caption}*` : ''));
        break;
      case 'image':
        out.push(`*[Image${b.caption ? `: ${b.caption}` : ''}]*`);
        if (!warnings.length) warnings.push('images are not embedded in Markdown; their captions are kept');
        break;
      case 'chart': {
        const t = chartRows(b.chart);
        out.push(`${b.chart.title ? `**${b.chart.title}**\n\n` : ''}${mdTable(t.columns, t.rows)}`);
        break;
      }
      case 'pageBreak':
        out.push('---');
        break;
    }
  }
  return { text: `${out.join('\n\n')}\n`, warnings };
}

export function documentToText(spec: DocumentSpec): { text: string; warnings: string[] } {
  const out: string[] = [spec.title, '='.repeat(Math.min(78, spec.title.length))];
  if (spec.author) out.push(spec.author);
  const table = (columns: string[], rows: string[][]) => [columns, ...rows].map((r) => columns.map((_, i) => (r[i] ?? '').replace(/\s*\n\s*/g, ' ')).join('\t')).join('\n');
  for (const b of spec.blocks) {
    switch (b.type) {
      case 'heading':
        out.push(`\n${b.text}\n${(b.level === 1 ? '=' : '-').repeat(Math.min(78, b.text.length))}`);
        break;
      case 'paragraph':
        out.push(b.text);
        break;
      case 'list':
        out.push(b.items.map((item, i) => `${b.ordered ? `${i + 1}.` : '-'} ${item}`).join('\n'));
        break;
      case 'table':
        out.push(table(b.columns, b.rows) + (b.caption ? `\n(${b.caption})` : ''));
        break;
      case 'image':
        out.push(`[Image${b.caption ? `: ${b.caption}` : ''}]`);
        break;
      case 'chart': {
        const t = chartRows(b.chart);
        out.push(`${b.chart.title ? `${b.chart.title}\n` : ''}${table(t.columns, t.rows)}`);
        break;
      }
      case 'pageBreak':
        out.push('\f');
        break;
    }
  }
  return { text: `${out.join('\n\n')}\n`, warnings: spec.blocks.some((b) => b.type === 'image') ? ['images are not part of a plain-text file; their captions are kept'] : [] };
}

export async function documentToHtml(spec: DocumentSpec, imageDataUri: (block: Extract<DocumentSpec['blocks'][number], { type: 'image' }>) => Promise<string>): Promise<{ text: string; warnings: string[] }> {
  const p = (text: string) => htmlEscape(text).replace(/\n/g, '<br>');
  const out: string[] = [];
  if (spec.header) out.push(`<header><small>${p(spec.header)}</small></header>`);
  out.push(`<h1>${p(spec.title)}</h1>`);
  if (spec.author) out.push(`<p><em>${p(spec.author)}</em></p>`);
  const table = (columns: string[], rows: string[][], caption?: string) =>
    `<table>${caption ? `<caption>${p(caption)}</caption>` : ''}<thead><tr>${columns.map((c) => `<th>${p(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${columns.map((_, i) => `<td>${p(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  for (const b of spec.blocks) {
    switch (b.type) {
      case 'heading':
        out.push(`<h${b.level + 1}>${p(b.text)}</h${b.level + 1}>`);
        break;
      case 'paragraph':
        out.push(`<p>${p(b.text)}</p>`);
        break;
      case 'list':
        out.push(`<${b.ordered ? 'ol' : 'ul'}>${b.items.map((item) => `<li>${p(item)}</li>`).join('')}</${b.ordered ? 'ol' : 'ul'}>`);
        break;
      case 'table':
        out.push(table(b.columns, b.rows, b.caption));
        break;
      case 'image':
        out.push(`<figure><img src="${await imageDataUri(b)}" alt="${htmlEscape(b.caption ?? '')}">${b.caption ? `<figcaption>${p(b.caption)}</figcaption>` : ''}</figure>`);
        break;
      case 'chart':
        // The chart is drawn by this application and contains no scripts or outside references.
        out.push(`<figure>${renderChartSvg(b.chart)}</figure>`);
        break;
      case 'pageBreak':
        out.push('<hr>');
        break;
    }
  }
  if (spec.footer) out.push(`<footer><small>${p(spec.footer)}</small></footer>`);
  return { text: htmlPage(spec.title, out.join('\n')), warnings: [] };
}

/** Text formats written from content the caller supplies as-is: checked, and made safe where the format can carry active content. */
export function renderTextSpec(spec: TextSpec, format: 'md' | 'txt' | 'csv' | 'json' | 'html' | 'code', title: string): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const content = spec.content.replace(/\u0000/g, '');
  if (format === 'json') {
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch (error) {
      throw new ArtifactError(`The content is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, 'invalid_spec');
    }
    return { text: `${JSON.stringify(value, null, 2)}\n`, warnings };
  }
  if (format === 'html') {
    const clean = sanitizeHtmlFragment(content);
    if (clean.removed.length) warnings.push(`removed from the HTML: ${clean.removed.join(', ')}`);
    return { text: htmlPage(title, clean.html), warnings };
  }
  if (format === 'csv') {
    // Cells a spreadsheet would run as a formula are neutralised; everything else is kept byte for byte.
    let changed = 0;
    const text = content.replace(/(^|[,;\t\n])(")?([=+\-@])(?=[^,;\t\n]*[A-Za-z(|!])/g, (whole, sep: string, quote: string | undefined, first: string) => {
      changed++;
      return `${sep}${quote ?? ''}'${first}`;
    });
    if (changed) warnings.push(`${changed} cell(s) starting with =, +, - or @ were prefixed with an apostrophe so that a spreadsheet does not run them as formulas`);
    return { text, warnings };
  }
  return { text: content, warnings };
}

export { csvSafe };
