import type { DataTable, NormalizedDocument } from '@cortexchat/core';
import { DocumentError, type DocumentLimits } from '../limits.js';
import { childrenOf, find, findAll, isNode, parseXml, textOf, type XmlNode } from '../xml.js';
import { SafeZip } from '../zip.js';
import { DocumentBuilder, clean1, columnIndex, emitDataTable } from './builder.js';

function xmlOf(zip: SafeZip, name: string): XmlNode[] | undefined {
  const text = zip.readText(name);
  return text === undefined ? undefined : parseXml(text);
}

/** Relationship id → target (resolved against the part's folder) and whether it points outside the file. */
function relationships(zip: SafeZip, partPath: string): Map<string, { target: string; external: boolean; type: string }> {
  const slash = partPath.lastIndexOf('/');
  const dir = slash >= 0 ? partPath.slice(0, slash) : '';
  const relsPath = `${dir ? `${dir}/` : ''}_rels/${partPath.slice(slash + 1)}.rels`;
  const out = new Map<string, { target: string; external: boolean; type: string }>();
  const xml = xmlOf(zip, relsPath);
  if (!xml) return out;
  for (const rel of findAll(xml, 'Relationship')) {
    const id = rel.attrs.Id;
    const target = rel.attrs.Target;
    if (!id || !target) continue;
    const external = rel.attrs.TargetMode === 'External';
    out.set(id, { target: external ? target : resolvePart(dir, target), external, type: (rel.attrs.Type ?? '').split('/').pop() ?? '' });
  }
  return out;
}

function resolvePart(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir ? dir.split('/') : [];
  for (const piece of target.split('/')) {
    if (piece === '..') parts.pop();
    else if (piece !== '.' && piece !== '') parts.push(piece);
  }
  return parts.join('/');
}

function coreProperties(zip: SafeZip, b: DocumentBuilder): void {
  const xml = xmlOf(zip, 'docProps/core.xml');
  if (!xml) return;
  const get = (tag: string) => {
    const node = find(xml, tag);
    const value = node ? clean1(textOf(node)) : '';
    return value || undefined;
  };
  const title = get('dc:title');
  const author = get('dc:creator');
  const created = get('dcterms:created');
  const modified = get('dcterms:modified');
  if (title) b.metadata.title = title.slice(0, 300);
  if (author) b.metadata.author = author.slice(0, 200);
  if (created && !Number.isNaN(Date.parse(created))) b.metadata.createdAt = new Date(created).toISOString();
  if (modified && !Number.isNaN(Date.parse(modified))) b.metadata.modifiedAt = new Date(modified).toISOString();
}

function activeContentWarnings(zip: SafeZip, b: DocumentBuilder): void {
  if (zip.list(/vbaProject\.bin$/i).length) b.warn('The file contains macros. They were not run and are not read.');
  if (zip.list(/\/embeddings\//i).length) b.warn('The file contains embedded objects. They were not opened.');
  if (zip.list(/\/activeX\//i).length) b.warn('The file contains ActiveX controls. They were ignored.');
  if (zip.list(/externalLinks\//i).length) b.warn('The file refers to other workbooks. Those links were not followed.');
}

// ---------------------------------------------------------------------- DOCX

/** Text of a WordprocessingML run container: w:t text, tabs and line breaks. */
function wordText(node: XmlNode): string {
  let out = '';
  const walk = (n: XmlNode) => {
    for (const child of n.children) {
      if (!isNode(child)) continue;
      if (child.tag === 'w:t' || child.tag === 'w:delText') {
        if (child.tag === 'w:t') out += textOf(child);
      } else if (child.tag === 'w:tab') out += '\t';
      else if (child.tag === 'w:br' || child.tag === 'w:cr') out += '\n';
      else if (child.tag === 'w:noBreakHyphen') out += '-';
      else if (child.tag === 'w:instrText' || child.tag === 'w:del' || child.tag === 'w:pPr' || child.tag === 'w:rPr') continue;
      else walk(child);
    }
  };
  walk(node);
  return out;
}

export function parseDocx(bytes: Uint8Array, limits: DocumentLimits): NormalizedDocument {
  const zip = new SafeZip(bytes, limits);
  const b = new DocumentBuilder('docx', limits);
  const documentXml = xmlOf(zip, 'word/document.xml');
  if (!documentXml) throw new DocumentError('the Word file has no document part', 'malformed');
  coreProperties(zip, b);
  activeContentWarnings(zip, b);

  // Style id → built-in style name. The name is language-independent ("heading 1"), the id is not ("Pealkiri1").
  const styleName = new Map<string, string>();
  const outline = new Map<string, number>();
  const stylesXml = xmlOf(zip, 'word/styles.xml');
  if (stylesXml) {
    for (const style of findAll(stylesXml, 'w:style')) {
      const id = style.attrs['w:styleId'];
      if (!id) continue;
      const name = find(style, 'w:name')?.attrs['w:val'];
      if (name) styleName.set(id, name.toLowerCase());
      const lvl = find(style, 'w:outlineLvl')?.attrs['w:val'];
      if (lvl !== undefined && /^\d$/.test(lvl)) outline.set(id, Number(lvl) + 1);
    }
  }
  const rels = relationships(zip, 'word/document.xml');
  const footnoteText = new Map<string, string>();
  const footnotesXml = xmlOf(zip, 'word/footnotes.xml');
  if (footnotesXml) {
    for (const fn of findAll(footnotesXml, 'w:footnote')) {
      const id = fn.attrs['w:id'];
      if (!id || fn.attrs['w:type']) continue; // separators
      const text = findAll(fn, 'w:p').map(wordText).join('\n');
      if (text.trim()) footnoteText.set(id, text);
    }
  }

  const headingLevel = (p: XmlNode): number | undefined => {
    const pPr = childrenOf(p, 'w:pPr')[0];
    if (!pPr) return undefined;
    const direct = find(pPr, 'w:outlineLvl')?.attrs['w:val'];
    if (direct !== undefined && /^[0-8]$/.test(direct)) return Number(direct) + 1;
    const styleId = find(pPr, 'w:pStyle')?.attrs['w:val'];
    if (!styleId) return undefined;
    const name = styleName.get(styleId) ?? styleId.toLowerCase();
    const m = /^heading\s*(\d)$/.exec(name);
    if (m) return Number(m[1]);
    if (name === 'title') return 1;
    if (name === 'subtitle') return 2;
    return outline.get(styleId);
  };
  const styleOf = (p: XmlNode): string => {
    const id = find(childrenOf(p, 'w:pPr')[0] ?? { tag: '', attrs: {}, children: [] }, 'w:pStyle')?.attrs['w:val'];
    return id ? (styleName.get(id) ?? id.toLowerCase()) : '';
  };

  let listItems: string[] = [];
  let listOrdered = false;
  const flushList = () => {
    if (listItems.length) b.list(listItems, listOrdered);
    listItems = [];
  };
  let images = 0;

  const paragraph = (p: XmlNode) => {
    for (const link of findAll(p, 'w:hyperlink')) {
      const rel = link.attrs['r:id'] ? rels.get(link.attrs['r:id']) : undefined;
      if (rel?.external) b.link(wordText(link), rel.target);
    }
    for (const drawing of findAll(p, 'w:drawing')) {
      const props = find(drawing, 'wp:docPr');
      images++;
      flushList();
      b.image({}, props?.attrs.name, props?.attrs.descr || props?.attrs.title);
    }
    const text = wordText(p);
    const level = headingLevel(p);
    if (level !== undefined && text.trim()) {
      flushList();
      b.heading(level, text);
      if (!b.metadata.title && level === 1) b.metadata.title = clean1(text).slice(0, 300);
    } else if (find(childrenOf(p, 'w:pPr')[0] ?? { tag: '', attrs: {}, children: [] }, 'w:numPr') || /^list (bullet|number|paragraph)/.test(styleOf(p))) {
      if (text.trim()) {
        listOrdered = /number/.test(styleOf(p));
        listItems.push(text);
      }
    } else {
      flushList();
      if (styleOf(p) === 'caption') b.caption(text);
      else b.paragraph(text);
    }
    for (const ref of findAll(p, 'w:footnoteReference')) {
      const id = ref.attrs['w:id'];
      const note = id ? footnoteText.get(id) : undefined;
      if (note) {
        flushList();
        b.footnote(note, {}, id);
      }
    }
  };

  const table = (tbl: XmlNode) => {
    flushList();
    const rows: string[][] = [];
    for (const tr of childrenOf(tbl, 'w:tr').slice(0, limits.maxRows)) {
      rows.push(childrenOf(tr, 'w:tc').slice(0, limits.maxColumns).map((tc) => clean1(findAll(tc, 'w:p').map(wordText).join(' '))));
    }
    const nonEmpty = rows.filter((r) => r.some((c) => c));
    if (nonEmpty.length) b.table(nonEmpty[0]!, nonEmpty.slice(1));
  };

  const body = find(documentXml, 'w:body');
  if (!body) throw new DocumentError('the Word file has no body', 'malformed');
  const walk = (container: XmlNode) => {
    for (const node of childrenOf(container)) {
      if (b.truncated) return;
      if (node.tag === 'w:p') paragraph(node);
      else if (node.tag === 'w:tbl') table(node);
      else if (node.tag === 'w:sdt' || node.tag === 'w:sdtContent' || node.tag === 'w:customXml' || node.tag === 'w:smartTag' || node.tag === 'w:ins') walk(node);
    }
  };
  walk(body);
  flushList();
  if (images) b.warn(`${images} image(s) are listed by name; their content is not read.`);
  b.warn('Word files do not store page numbers; locations are given by section heading.');
  return b.build();
}

// ---------------------------------------------------------------------- XLSX

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(code: string): boolean {
  // Remove quoted text, escaped characters and bracketed sections, then look for date/time letters.
  const bare = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');
  return /[dmyhs]/i.test(bare) && !/^[#0.,% ]*$/.test(bare) && !/general/i.test(bare);
}

/** Excel serial date → ISO string (date only when there is no time part). 1900 date system, including its leap-year bug. */
export function excelSerialToIso(serial: number, date1904 = false): string | undefined {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return undefined;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const adjusted = !date1904 && serial < 60 ? serial + 1 : serial;
  const ms = epoch + Math.round(adjusted * 86_400_000);
  const iso = new Date(ms).toISOString();
  return Number.isInteger(serial) ? iso.slice(0, 10) : iso.slice(0, 19);
}

type Cell = string | number | boolean | null;

/** Turns a sparse grid into a typed table: the first non-empty row is the header. */
function gridToTable(name: string, grid: Map<number, Map<number, Cell>>, formulas: Record<string, string>, limits: DocumentLimits, b: DocumentBuilder): { table: DataTable; firstRow: number; firstCol: number; all: Cell[][] } | undefined {
  const rowNumbers = [...grid.keys()].filter((r) => [...grid.get(r)!.values()].some((v) => v !== null && v !== '')).sort((a, c) => a - c);
  if (!rowNumbers.length) return undefined;
  let minCol = Infinity;
  let maxCol = -1;
  for (const r of rowNumbers) for (const [c, v] of grid.get(r)!) if (v !== null && v !== '') {
    if (c < minCol) minCol = c;
    if (c > maxCol) maxCol = c;
  }
  if (maxCol - minCol + 1 > limits.maxColumns) {
    b.warn(`Sheet "${name}": only the first ${limits.maxColumns} columns were read.`);
    maxCol = minCol + limits.maxColumns - 1;
  }
  const headerRow = rowNumbers[0]!;
  const width = maxCol - minCol + 1;
  const header = Array.from({ length: width }, (_, i) => {
    const v = grid.get(headerRow)!.get(minCol + i);
    return v === null || v === undefined || v === '' ? `Column ${i + 1}` : clean1(String(v));
  });
  const rows: Cell[][] = [];
  // Rows keep their real distance from the header so cell references stay true; gaps become empty rows (bounded).
  const last = rowNumbers[rowNumbers.length - 1]!;
  const span = last - headerRow;
  if (span > limits.maxRows) b.warn(`Sheet "${name}": only the first ${limits.maxRows.toLocaleString('en')} rows were read.`);
  for (let r = headerRow + 1; r <= Math.min(last, headerRow + limits.maxRows); r++) {
    const row = grid.get(r);
    rows.push(Array.from({ length: width }, (_, i) => row?.get(minCol + i) ?? null));
  }
  const table: DataTable = { name, columns: header, rows: rows.slice(0, limits.maxDataRows), origin: `${String.fromCharCode(65 + (minCol % 26))}${headerRow}`, ...(Object.keys(formulas).length ? { formulas } : {}), ...(rows.length > limits.maxDataRows ? { truncated: true } : {}) };
  return { table, firstRow: headerRow, firstCol: minCol, all: rows };
}

export function parseXlsx(bytes: Uint8Array, limits: DocumentLimits): NormalizedDocument {
  const zip = new SafeZip(bytes, limits);
  const b = new DocumentBuilder('xlsx', limits);
  const workbook = xmlOf(zip, 'xl/workbook.xml');
  if (!workbook) throw new DocumentError('the Excel file has no workbook part', 'malformed');
  coreProperties(zip, b);
  activeContentWarnings(zip, b);
  const date1904 = find(workbook, 'workbookPr')?.attrs.date1904 === '1';
  const rels = relationships(zip, 'xl/workbook.xml');

  const shared: string[] = [];
  const sst = xmlOf(zip, 'xl/sharedStrings.xml');
  if (sst) for (const si of findAll(sst, 'si')) shared.push(findAll(si, 't').map(textOf).join(''));

  // Which cell styles are dates.
  const dateStyle: boolean[] = [];
  const styles = xmlOf(zip, 'xl/styles.xml');
  if (styles) {
    const custom = new Map<number, string>();
    for (const fmt of findAll(styles, 'numFmt')) custom.set(Number(fmt.attrs.numFmtId), fmt.attrs.formatCode ?? '');
    const cellXfs = find(styles, 'cellXfs');
    if (cellXfs) for (const xf of childrenOf(cellXfs, 'xf')) {
      const id = Number(xf.attrs.numFmtId ?? 0);
      dateStyle.push(BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!)));
    }
  }

  const sheets = findAll(workbook, 'sheet');
  if (sheets.length > limits.maxSheets) b.warn(`Only the first ${limits.maxSheets} sheets were read.`);
  const names: string[] = [];
  let formulaCount = 0;
  for (const sheet of sheets.slice(0, limits.maxSheets)) {
    if (b.truncated) break;
    const name = clean1(sheet.attrs.name ?? '') || `Sheet${names.length + 1}`;
    const rel = sheet.attrs['r:id'] ? rels.get(sheet.attrs['r:id']) : undefined;
    if (!rel || rel.external || !/worksheets\//.test(rel.target)) continue; // chart sheets, macro sheets: skipped
    names.push(name);
    const xml = xmlOf(zip, rel.target);
    if (!xml) continue;
    const data = find(xml, 'sheetData');
    if (!data) continue;
    const grid = new Map<number, Map<number, Cell>>();
    const formulas: Record<string, string> = {};
    let rowCount = 0;
    let nextRow = 1;
    for (const row of childrenOf(data, 'row')) {
      const r = row.attrs.r ? Number(row.attrs.r) : nextRow;
      nextRow = r + 1;
      if (++rowCount > limits.maxRows + 1) break;
      const cells = new Map<number, Cell>();
      let nextCol = 0;
      for (const c of childrenOf(row, 'c')) {
        const ref = c.attrs.r;
        const m = ref ? /^([A-Z]{1,3})(\d+)$/.exec(ref) : null;
        const col = m ? columnIndex(m[1]!) : nextCol;
        nextCol = col + 1;
        if (col > 16_384) continue;
        const type = c.attrs.t ?? 'n';
        const v = childrenOf(c, 'v')[0];
        const raw = v ? textOf(v) : undefined;
        let value: Cell = null;
        if (type === 's') value = raw !== undefined ? (shared[Number(raw)] ?? '') : null;
        else if (type === 'inlineStr') value = findAll(c, 't').map(textOf).join('');
        else if (type === 'str') value = raw ?? '';
        else if (type === 'b') value = raw === '1';
        else if (type === 'e') value = raw ?? '#ERROR';
        else if (type === 'd') value = raw ?? null;
        else if (raw !== undefined && raw !== '') {
          const n = Number(raw);
          if (Number.isFinite(n)) value = dateStyle[Number(c.attrs.s ?? -1)] ? (excelSerialToIso(n, date1904) ?? n) : n;
          else value = raw;
        }
        const f = childrenOf(c, 'f')[0];
        if (f && ref) {
          const text = textOf(f);
          if (text && formulaCount < 20_000) {
            formulas[ref] = `=${text}`.slice(0, 500);
            formulaCount++;
          }
        }
        if (value !== null && value !== '') cells.set(col, value);
      }
      if (cells.size) grid.set(r, cells);
    }
    const built = gridToTable(name, grid, formulas, limits, b);
    b.resetSection();
    b.heading(1, name, { sheet: name });
    if (!built) {
      b.paragraph('(empty sheet)', { sheet: name });
      continue;
    }
    emitDataTable(b, { ...built.table, rows: built.all }, { sheet: name, firstRow: built.firstRow, firstCol: built.firstCol });
    b.tables.pop();
    b.data(built.table);
    const formulaRefs = Object.entries(formulas);
    if (formulaRefs.length) b.paragraph(`Formulas in sheet ${name}: ${formulaRefs.slice(0, 60).map(([ref, f]) => `${ref} ${f}`).join('; ')}${formulaRefs.length > 60 ? ` … (${formulaRefs.length} in total)` : ''}`, { sheet: name });
  }
  b.metadata.sheetNames = names;
  if (formulaCount) b.warn('Formula results are the values stored in the file when it was last saved; formulas are not recalculated on import.');
  if (!b.blocks.length) throw new DocumentError('the Excel file contains no readable sheet', 'empty');
  return b.build();
}

// ---------------------------------------------------------------------- PPTX

function drawingParagraphs(shape: XmlNode): string[] {
  const out: string[] = [];
  for (const p of findAll(shape, 'a:p')) {
    let text = '';
    const walk = (n: XmlNode) => {
      for (const child of childrenOf(n)) {
        if (child.tag === 'a:t') text += textOf(child);
        else if (child.tag === 'a:br') text += '\n';
        else if (child.tag === 'a:tab') text += '\t';
        else if (child.tag !== 'a:pPr' && child.tag !== 'a:rPr' && child.tag !== 'a:endParaRPr') walk(child);
      }
    };
    walk(p);
    if (text.trim()) out.push(text);
  }
  return out;
}

export function parsePptx(bytes: Uint8Array, limits: DocumentLimits): NormalizedDocument {
  const zip = new SafeZip(bytes, limits);
  const b = new DocumentBuilder('pptx', limits);
  const presentation = xmlOf(zip, 'ppt/presentation.xml');
  if (!presentation) throw new DocumentError('the PowerPoint file has no presentation part', 'malformed');
  coreProperties(zip, b);
  activeContentWarnings(zip, b);
  const rels = relationships(zip, 'ppt/presentation.xml');
  const slidePaths: string[] = [];
  for (const id of findAll(presentation, 'p:sldId')) {
    const rel = id.attrs['r:id'] ? rels.get(id.attrs['r:id']) : undefined;
    if (rel && !rel.external) slidePaths.push(rel.target);
  }
  if (slidePaths.length > limits.maxSlides) b.warn(`Only the first ${limits.maxSlides} slides were read.`);
  b.metadata.slideCount = slidePaths.length;
  let slideNo = 0;
  for (const path of slidePaths.slice(0, limits.maxSlides)) {
    if (b.truncated) break;
    slideNo++;
    const xml = xmlOf(zip, path);
    if (!xml) continue;
    const at = { slide: slideNo };
    b.resetSection();
    const tree = find(xml, 'p:spTree');
    if (!tree) continue;
    const slideRels = relationships(zip, path);
    let titled = false;
    const shapes: XmlNode[] = [];
    const collect = (n: XmlNode) => {
      for (const child of childrenOf(n)) {
        if (child.tag === 'p:sp' || child.tag === 'p:graphicFrame' || child.tag === 'p:pic') shapes.push(child);
        else if (child.tag === 'p:grpSp') collect(child);
      }
    };
    collect(tree);
    // The title first, wherever it sits in the file.
    for (const sp of shapes) {
      const ph = find(sp, 'p:ph');
      if (sp.tag === 'p:sp' && ph && (ph.attrs.type === 'title' || ph.attrs.type === 'ctrTitle')) {
        const text = drawingParagraphs(sp).join(' ');
        if (text.trim()) {
          b.heading(1, text, at);
          titled = true;
          if (slideNo === 1 && !b.metadata.title) b.metadata.title = clean1(text).slice(0, 300);
        }
      }
    }
    if (!titled) b.heading(1, `Slide ${slideNo}`, at);
    for (const sp of shapes) {
      const ph = find(sp, 'p:ph');
      if (sp.tag === 'p:sp') {
        if (ph && (ph.attrs.type === 'title' || ph.attrs.type === 'ctrTitle')) continue;
        if (ph && (ph.attrs.type === 'sldNum' || ph.attrs.type === 'dt' || ph.attrs.type === 'ftr')) continue;
        const paragraphs = drawingParagraphs(sp);
        if (paragraphs.length > 1) b.list(paragraphs, false, at);
        else if (paragraphs.length === 1) b.paragraph(paragraphs[0]!, at);
        for (const link of findAll(sp, 'a:hlinkClick')) {
          const rel = link.attrs['r:id'] ? slideRels.get(link.attrs['r:id']) : undefined;
          if (rel?.external) b.link(paragraphs.join(' ').slice(0, 200), rel.target, at);
        }
      } else if (sp.tag === 'p:graphicFrame') {
        const tbl = find(sp, 'a:tbl');
        if (tbl) {
          const rows = childrenOf(tbl, 'a:tr').slice(0, limits.maxRows).map((tr) => childrenOf(tr, 'a:tc').slice(0, limits.maxColumns).map((tc) => clean1(drawingParagraphs(tc).join(' '))));
          if (rows.length) b.table(rows[0]!, rows.slice(1), at);
        } else if (find(sp, 'c:chart')) {
          b.image(at, find(sp, 'p:cNvPr')?.attrs.name, 'chart (its data is not read)');
        }
      } else if (sp.tag === 'p:pic') {
        const props = find(sp, 'p:cNvPr');
        b.image(at, props?.attrs.name, props?.attrs.descr || props?.attrs.title);
      }
    }
    for (const rel of slideRels.values()) {
      if (rel.type === 'notesSlide' && !rel.external) {
        const notes = xmlOf(zip, rel.target);
        if (!notes) continue;
        const text = findAll(notes, 'p:sp')
          .filter((sp) => find(sp, 'p:ph')?.attrs.type === 'body')
          .flatMap(drawingParagraphs)
          .join('\n');
        if (text.trim()) b.notes(text, at);
      }
    }
  }
  if (!slideNo) throw new DocumentError('the presentation contains no slide', 'empty');
  return b.build();
}

// --------------------------------------------------------------- OpenDocument

function odfMeta(zip: SafeZip, b: DocumentBuilder): void {
  const xml = xmlOf(zip, 'meta.xml');
  if (!xml) return;
  const get = (tag: string) => {
    const node = find(xml, tag);
    return node ? clean1(textOf(node)) || undefined : undefined;
  };
  const title = get('dc:title');
  const author = get('meta:initial-creator') ?? get('dc:creator');
  const created = get('meta:creation-date');
  const modified = get('dc:date');
  if (title) b.metadata.title = title.slice(0, 300);
  if (author) b.metadata.author = author.slice(0, 200);
  if (created && !Number.isNaN(Date.parse(created))) b.metadata.createdAt = new Date(created).toISOString();
  if (modified && !Number.isNaN(Date.parse(modified))) b.metadata.modifiedAt = new Date(modified).toISOString();
}

function odfText(node: XmlNode): string {
  let out = '';
  for (const child of node.children) {
    if (!isNode(child)) out += child;
    else if (child.tag === 'text:s') out += ' '.repeat(Math.min(Number(child.attrs['text:c'] ?? 1) || 1, 100));
    else if (child.tag === 'text:tab') out += '\t';
    else if (child.tag === 'text:line-break') out += '\n';
    else if (child.tag === 'text:note' || child.tag === 'office:annotation' || child.tag === 'text:tracked-changes' || child.tag === 'text:page-number' || child.tag === 'text:page-count') continue;
    else out += odfText(child);
  }
  return out;
}

function odfBody(b: DocumentBuilder, container: XmlNode, limits: DocumentLimits, at: { slide?: number } = {}): void {
  for (const node of childrenOf(container)) {
    if (b.truncated) return;
    if (node.tag === 'text:h') b.heading(Number(node.attrs['text:outline-level'] ?? 1) || 1, odfText(node), at);
    else if (node.tag === 'text:p') {
      for (const a of findAll(node, 'text:a')) if (a.attrs['xlink:href']) b.link(odfText(a), a.attrs['xlink:href'], at);
      b.paragraph(odfText(node), at);
      for (const note of findAll(node, 'text:note')) {
        const noteBody = find(note, 'text:note-body');
        if (noteBody) b.footnote(findAll(noteBody, 'text:p').map(odfText).join('\n'), at, find(note, 'text:note-citation') ? textOf(find(note, 'text:note-citation')!) : undefined);
      }
    } else if (node.tag === 'text:list') {
      b.list(childrenOf(node, 'text:list-item').map((li) => findAll(li, 'text:p').map(odfText).join(' ')), false, at);
    } else if (node.tag === 'table:table') {
      const rows = findAll(node, 'table:table-row').slice(0, limits.maxRows).map((tr) => childrenOf(tr, 'table:table-cell').slice(0, limits.maxColumns).map((tc) => clean1(findAll(tc, 'text:p').map(odfText).join(' '))));
      const nonEmpty = rows.filter((r) => r.some((c) => c));
      if (nonEmpty.length) b.table(nonEmpty[0]!, nonEmpty.slice(1), at);
    } else if (node.tag === 'draw:frame') {
      const image = find(node, 'draw:image');
      // A table on a slide is stored in a frame, next to a picture of itself for programs that cannot draw it.
      const table = childrenOf(node, 'table:table')[0];
      if (table) odfBody(b, { tag: 'x', attrs: {}, children: [table] }, limits, at);
      else if (image) b.image(at, node.attrs['draw:name'], find(node, 'svg:desc') ? textOf(find(node, 'svg:desc')!) : undefined);
      const box = find(node, 'draw:text-box');
      if (box) odfBody(b, box, limits, at);
    } else if (node.tag === 'text:section' || node.tag === 'draw:g' || node.tag === 'draw:custom-shape' || node.tag === 'office:forms') odfBody(b, node, limits, at);
  }
}

export function parseOdt(bytes: Uint8Array, limits: DocumentLimits): NormalizedDocument {
  const zip = new SafeZip(bytes, limits);
  const b = new DocumentBuilder('odt', limits);
  const content = xmlOf(zip, 'content.xml');
  const text = content ? find(content, 'office:text') : undefined;
  if (!text) throw new DocumentError('the OpenDocument file has no text body', 'malformed');
  odfMeta(zip, b);
  if (zip.list(/^Basic\//).length || zip.list(/^Scripts\//).length) b.warn('The file contains macros. They were not run and are not read.');
  odfBody(b, text, limits);
  b.warn('OpenDocument text files do not store page numbers; locations are given by section heading.');
  return b.build();
}

export function parseOds(bytes: Uint8Array, limits: DocumentLimits): NormalizedDocument {
  const zip = new SafeZip(bytes, limits);
  const b = new DocumentBuilder('ods', limits);
  const content = xmlOf(zip, 'content.xml');
  const sheetRoot = content ? find(content, 'office:spreadsheet') : undefined;
  if (!sheetRoot) throw new DocumentError('the OpenDocument spreadsheet has no sheet', 'malformed');
  odfMeta(zip, b);
  if (zip.list(/^Basic\//).length || zip.list(/^Scripts\//).length) b.warn('The file contains macros. They were not run and are not read.');
  const names: string[] = [];
  for (const sheet of childrenOf(sheetRoot, 'table:table').slice(0, limits.maxSheets)) {
    if (b.truncated) break;
    const name = clean1(sheet.attrs['table:name'] ?? '') || `Sheet${names.length + 1}`;
    names.push(name);
    const grid = new Map<number, Map<number, Cell>>();
    const formulas: Record<string, string> = {};
    let r = 0;
    for (const row of findAll(sheet, 'table:table-row')) {
      // "Repeated" rows and cells are how an empty million-row sheet is stored; repeats are bounded, never expanded blindly.
      const repeatRows = Math.max(1, Number(row.attrs['table:number-rows-repeated'] ?? 1) || 1);
      const cells = new Map<number, Cell>();
      let c = 0;
      for (const cell of childrenOf(row)) {
        if (cell.tag !== 'table:table-cell' && cell.tag !== 'table:covered-table-cell') continue;
        const repeat = Math.max(1, Number(cell.attrs['table:number-columns-repeated'] ?? 1) || 1);
        const type = cell.attrs['office:value-type'];
        let value: Cell = null;
        if (type === 'float' || type === 'currency' || type === 'percentage') {
          const n = Number(cell.attrs['office:value']);
          value = Number.isFinite(n) ? n : null;
        } else if (type === 'date') value = cell.attrs['office:date-value'] ?? null;
        else if (type === 'boolean') value = cell.attrs['office:boolean-value'] === 'true';
        else if (type === 'time') value = cell.attrs['office:time-value'] ?? null;
        else {
          const text = findAll(cell, 'text:p').map(odfText).join('\n');
          value = text === '' ? null : text;
        }
        if (value !== null) {
          for (let k = 0; k < Math.min(repeat, limits.maxColumns) && c + k < limits.maxColumns * 4; k++) cells.set(c + k, value);
          const f = cell.attrs['table:formula'];
          if (f && Object.keys(formulas).length < 20_000) formulas[`${colLetters(c)}${r + 1}`] = f.replace(/^of:/, '').slice(0, 500);
        }
        c += repeat;
        if (c > 20_000) break;
      }
      if (cells.size) for (let k = 0; k < Math.min(repeatRows, 1000) && r + k < limits.maxRows * 2; k++) grid.set(r + k + 1, cells);
      r += repeatRows;
      if (r > 2_000_000) break;
    }
    const built = gridToTable(name, grid, formulas, limits, b);
    b.resetSection();
    b.heading(1, name, { sheet: name });
    if (!built) {
      b.paragraph('(empty sheet)', { sheet: name });
      continue;
    }
    emitDataTable(b, { ...built.table, rows: built.all }, { sheet: name, firstRow: built.firstRow, firstCol: built.firstCol });
    b.tables.pop();
    b.data(built.table);
  }
  b.metadata.sheetNames = names;
  if (!names.length) throw new DocumentError('the OpenDocument spreadsheet contains no sheet', 'empty');
  return b.build();
}

function colLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function parseOdp(bytes: Uint8Array, limits: DocumentLimits): NormalizedDocument {
  const zip = new SafeZip(bytes, limits);
  const b = new DocumentBuilder('odp', limits);
  const content = xmlOf(zip, 'content.xml');
  const root = content ? find(content, 'office:presentation') : undefined;
  if (!root) throw new DocumentError('the OpenDocument presentation has no slides', 'malformed');
  odfMeta(zip, b);
  const pages = childrenOf(root, 'draw:page');
  b.metadata.slideCount = pages.length;
  let slideNo = 0;
  for (const page of pages.slice(0, limits.maxSlides)) {
    if (b.truncated) break;
    slideNo++;
    const at = { slide: slideNo };
    b.resetSection();
    const title = childrenOf(page, 'draw:frame').find((f) => f.attrs['presentation:class'] === 'title');
    const titleText = title ? findAll(title, 'text:p').map(odfText).join(' ') : '';
    b.heading(1, titleText.trim() ? titleText : `Slide ${slideNo}`, at);
    for (const frame of childrenOf(page)) {
      if (frame === title) continue;
      if (frame.tag === 'presentation:notes') {
        const text = childrenOf(frame, 'draw:frame')
          .filter((f) => f.attrs['presentation:class'] === 'notes')
          .flatMap((f) => findAll(f, 'text:p').map(odfText))
          .join('\n');
        if (text.trim()) b.notes(text, at);
      } else if (frame.tag === 'draw:frame') odfBody(b, { tag: 'x', attrs: {}, children: [frame] }, limits, at);
    }
  }
  if (!slideNo) throw new DocumentError('the presentation contains no slide', 'empty');
  return b.build();
}
