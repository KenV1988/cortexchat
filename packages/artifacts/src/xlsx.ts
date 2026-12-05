import { strToU8, zipSync } from 'fflate';
import { ArtifactError, type ColumnType, type SheetSpec, type SpreadsheetCell, type SpreadsheetSpec } from './spec.js';
import { XML_HEADER, xmlEscape } from './xml.js';

/**
 * Writes an Office Open XML workbook directly: a ZIP of a handful of XML
 * parts. No macros, no external links, no embedded objects can come out of
 * this writer, because it has no code path that writes them.
 */

/** "A", "B", … "Z", "AA", … for a 0-based column index. */
export function columnLetter(index: number): string {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const FORBIDDEN_FUNCTIONS = /\b(WEBSERVICE|FILTERXML|HYPERLINK|CALL|REGISTER(\.ID)?|EXEC|RTD|DDE|DDEAUTO|SQL\.REQUEST|EVALUATE|IMPORTXML|IMPORTDATA|IMPORTHTML|IMPORTRANGE|IMPORTFEED|IMAGE|INFO|CELL|INDIRECT)\s*\(/i;

/**
 * Accepts an ordinary calculation and refuses anything that could reach
 * outside the workbook or start a program. Returns the formula without a
 * leading "=".
 */
export function checkFormula(raw: string): string {
  const formula = raw.trim().replace(/^=+/, '').trim();
  const refuse = (why: string): never => {
    throw new ArtifactError(`The formula "${raw.slice(0, 80)}" was refused: ${why}.`, 'unsafe_formula');
  };
  if (!formula) refuse('it is empty');
  if (formula.length > 1000) refuse('it is too long');
   
  if (/[\u0000-\u001f]/.test(formula)) refuse('it contains control characters');
  const unquoted = formula.replace(/"(?:[^"]|"")*"/g, '""');
  if (unquoted.split('"').length % 2 === 0) refuse('a text in quotes is not closed');
  if (FORBIDDEN_FUNCTIONS.test(unquoted)) refuse('it uses a function that reaches outside the workbook or runs code');
  if (unquoted.includes('|')) refuse('it contains a DDE link');
  if (unquoted.includes('[') || unquoted.includes(']')) refuse('it refers to another workbook');
  if (/:\/\/|\\\\/.test(formula)) refuse('it contains a network address');
  if (/^[\s]*[-+]?\s*cmd\b/i.test(unquoted)) refuse('it tries to start a program');
  let depth = 0;
  for (const ch of unquoted.replace(/'[^']*'/g, 'x')) {
    if (ch === '(') depth++;
    if (ch === ')' && --depth < 0) refuse('its parentheses do not match');
  }
  if (depth !== 0) refuse('its parentheses do not match');
  return formula;
}

/** A sheet name Excel accepts: at most 31 characters, none of \ / ? * [ ] :, no leading or trailing apostrophe, unique. */
export function safeSheetNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, i) => {
     
    let name = raw.replace(/[\\/?*[\]:\u0000-\u001f]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31).trim() || `Sheet${i + 1}`;
    if (name.toLowerCase() === 'history') name = 'History_';
    let candidate = name;
    for (let k = 2; used.has(candidate.toLowerCase()); k++) candidate = `${name.slice(0, 31 - String(k).length - 1)} ${k}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** Days since 1899-12-30 for an ISO date (and fraction of a day for a time), the way spreadsheets store dates. */
export function dateSerial(iso: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(iso.trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || y < 1900) return undefined;
  return (ms - Date.UTC(1899, 11, 30)) / 86_400_000;
}

// Cell style indexes written into styles.xml below.
const STYLE = { plain: 0, header: 1, number: 2, integer: 3, currency: 4, percent: 5, date: 6, bold: 7, boldNumber: 8, boldInteger: 9, boldCurrency: 10, boldPercent: 11 } as const;
const STYLE_OF: Record<ColumnType, number> = { text: STYLE.plain, boolean: STYLE.plain, number: STYLE.number, integer: STYLE.integer, currency: STYLE.currency, percent: STYLE.percent, date: STYLE.date };
const BOLD_OF: Record<ColumnType, number> = { text: STYLE.bold, boolean: STYLE.bold, date: STYLE.bold, number: STYLE.boldNumber, integer: STYLE.boldInteger, currency: STYLE.boldCurrency, percent: STYLE.boldPercent };

function stylesXml(currency: string): string {
  const cur = xmlEscape(`#,##0.00${currency ? `\\ "${currency}"` : ''}`);
  const xf = (numFmtId: number, fontId: number, fillId = 0) => `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ''}${fontId ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}/>`;
  return `${XML_HEADER}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="${cur}"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE5E7EB"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="12">${[xf(0, 0), xf(0, 1, 2), xf(4, 0), xf(3, 0), xf(164, 0), xf(10, 0), xf(165, 0), xf(0, 1), xf(4, 1), xf(3, 1), xf(164, 1), xf(10, 1)].join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function textCell(ref: string, text: string, style: number): string {
  // Excel's limit for one cell is 32,767 characters.
  const value = text.length > 32_767 ? text.slice(0, 32_767) : text;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

function dataCell(ref: string, cell: SpreadsheetCell | undefined, type: ColumnType, warnings: string[]): string {
  if (cell === null || cell === undefined || cell === '') return '';
  const style = STYLE_OF[type];
  if (typeof cell === 'object') return `<c r="${ref}" s="${style}"><f>${xmlEscape(checkFormula(cell.formula))}</f></c>`;
  if (typeof cell === 'boolean') return `<c r="${ref}" s="${STYLE.plain}" t="b"><v>${cell ? 1 : 0}</v></c>`;
  if (typeof cell === 'number') return `<c r="${ref}" s="${style}"><v>${cell}</v></c>`;
  // A string. It is written as text unless the column type says it is a date or a number that parses cleanly.
  // A string is never written as a formula, whatever it starts with.
  if (type === 'date') {
    const serial = dateSerial(cell);
    if (serial !== undefined) return `<c r="${ref}" s="${style}"><v>${serial}</v></c>`;
    warnings.push(`${ref}: "${cell.slice(0, 30)}" is not a date in YYYY-MM-DD form and was written as text`);
    return textCell(ref, cell, STYLE.plain);
  }
  if (type !== 'text' && type !== 'boolean' && /^-?\d+(\.\d+)?$/.test(cell.trim())) return `<c r="${ref}" s="${style}"><v>${Number(cell.trim())}</v></c>`;
  return textCell(ref, cell, STYLE.plain);
}

const TOTAL_FUNCTION = { sum: 'SUM', average: 'AVERAGE', count: 'COUNTA' } as const;

function sheetXml(sheet: SheetSpec, warnings: string[], name: string): string {
  const cols = sheet.columns;
  const lastCol = columnLetter(cols.length - 1);
  const rows: string[] = [];
  rows.push(`<row r="1">${cols.map((c, i) => textCell(`${columnLetter(i)}1`, c.header, STYLE.header)).join('')}</row>`);
  sheet.rows.forEach((row, r) => {
    const cells = cols.map((c, i) => dataCell(`${columnLetter(i)}${r + 2}`, row[i], c.type, warnings)).join('');
    rows.push(`<row r="${r + 2}">${cells}</row>`);
  });
  const lastData = sheet.rows.length + 1;
  let lastRow = lastData;
  if (sheet.totals && sheet.rows.length > 0) {
    lastRow = lastData + 1;
    const wanted = sheet.totals.columns;
    const labelAt = cols.findIndex((c) => wanted[c.header] === undefined);
    const cells = cols.map((c, i) => {
      const ref = `${columnLetter(i)}${lastRow}`;
      const fn = wanted[c.header];
      if (fn) return `<c r="${ref}" s="${BOLD_OF[fn === 'count' ? 'integer' : c.type]}"><f>${TOTAL_FUNCTION[fn]}(${columnLetter(i)}2:${columnLetter(i)}${lastData})</f></c>`;
      return i === labelAt ? textCell(ref, sheet.totals!.label, STYLE.bold) : '';
    });
    rows.push(`<row r="${lastRow}">${cells.join('')}</row>`);
  } else if (sheet.totals) {
    warnings.push(`sheet "${name}": no totals row was written because the sheet has no data rows`);
  }
  const widths = cols.map((c, i) => {
    const longest = Math.max(c.header.length, ...sheet.rows.slice(0, 200).map((row) => (typeof row[i] === 'string' ? (row[i] as string).length : typeof row[i] === 'number' ? String(row[i]).length + 3 : 6)));
    return c.width ?? Math.min(60, Math.max(8, longest + 2));
  });
  const validations = cols
    .map((c, i) => (c.validationList ? `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${columnLetter(i)}2:${columnLetter(i)}${Math.max(lastData, 2) + 200}"><formula1>"${xmlEscape(c.validationList.join(','))}"</formula1></dataValidation>` : ''))
    .filter(Boolean);
  return `${XML_HEADER}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:${lastCol}${lastRow}"/>
<sheetViews><sheetView workbookViewId="0">${sheet.freezeHeader ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ''}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.join('')}</sheetData>
${sheet.filter ? `<autoFilter ref="A1:${lastCol}${lastData}"/>` : ''}${validations.length ? `<dataValidations count="${validations.length}">${validations.join('')}</dataValidations>` : ''}
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`;
}

export function generateXlsx(spec: SpreadsheetSpec): { bytes: Uint8Array; warnings: string[] } {
  const warnings: string[] = [];
  const names = safeSheetNames(spec.sheets.map((s) => s.name));
  names.forEach((n, i) => {
    if (n !== spec.sheets[i]!.name) warnings.push(`sheet "${spec.sheets[i]!.name}" was renamed "${n}" to fit spreadsheet naming rules`);
  });
  const files: Record<string, Uint8Array> = {};
  const put = (path: string, xml: string) => {
    files[path] = strToU8(xml);
  };
  put(
    '[Content_Types].xml',
    `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
  );
  put(
    '_rels/.rels',
    `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
  );
  put(
    'docProps/core.xml',
    `${XML_HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(spec.title ?? '')}</dc:title><dc:creator>cortexchat</dc:creator></cp:coreProperties>`,
  );
  put(
    'xl/workbook.xml',
    `${XML_HEADER}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${names.map((n, i) => `<sheet name="${xmlEscape(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`,
  );
  put(
    'xl/_rels/workbook.xml.rels',
    `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  put('xl/styles.xml', stylesXml(spec.currency));
  spec.sheets.forEach((sheet, i) => put(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet, warnings, names[i]!)));
  return { bytes: zipSync(files, { level: 6 }), warnings: warnings.slice(0, 50) };
}

/** A value made safe for a CSV cell: text that a spreadsheet would run as a formula is prefixed with an apostrophe. */
export function csvSafe(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function generateCsv(spec: SpreadsheetSpec, sheetName?: string): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const sheet = sheetName ? spec.sheets.find((s) => s.name === sheetName) : spec.sheets[0];
  if (!sheet) throw new ArtifactError(`There is no sheet named "${sheetName}".`, 'invalid_spec');
  if (spec.sheets.length > 1) warnings.push(`CSV holds one sheet: only "${sheet.name}" was written`);
  const quote = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [sheet.columns.map((c) => quote(csvSafe(c.header))).join(',')];
  let formulas = 0;
  for (const row of sheet.rows) {
    lines.push(
      sheet.columns
        .map((_, i) => {
          const cell = row[i];
          if (cell === null || cell === undefined) return '';
          if (typeof cell === 'object') {
            formulas++;
            return '';
          }
          return typeof cell === 'string' ? quote(csvSafe(cell)) : String(cell);
        })
        .join(','),
    );
  }
  if (formulas) warnings.push(`${formulas} formula cell(s) were left empty: CSV cannot hold formulas`);
  if (sheet.totals) warnings.push('the totals row was not written: CSV cannot hold formulas');
  return { text: `${lines.join('\r\n')}\r\n`, warnings };
}
