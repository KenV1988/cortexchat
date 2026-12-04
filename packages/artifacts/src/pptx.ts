import { strToU8, zipSync } from 'fflate';
import { renderChartSvg, resolveImage, svgToPng, type PngImage } from './chart.js';
import type { PresentationSpec, SlideSpec } from './spec.js';
import { XML_HEADER, xmlEscape } from './xml.js';

/**
 * Writes a PowerPoint (Office Open XML) presentation directly: one slide
 * master, two layouts, the slides, their pictures and speaker notes.
 * Charts are placed as pictures drawn by the application. The writer has
 * no code path for macros, embedded objects or external links.
 */

const W = 12_192_000; // 16:9, in EMU
const H = 6_858_000;
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (items: Array<[id: string, type: string, target: string]>) =>
  `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const xfrm = (x: number, y: number, cx: number, cy: number) => `<a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(cx)}" cy="${Math.round(cy)}"/></a:xfrm>`;

function paragraphs(texts: string[], runProps = '', pPr = ''): string {
  return texts
    .map((t) => `<a:p>${pPr}${t.split('\n').map((line, i) => `${i ? '<a:br/>' : ''}<a:r><a:rPr lang="en-US"${runProps} dirty="0"/><a:t>${xmlEscape(line)}</a:t></a:r>`).join('')}</a:p>`)
    .join('');
}

function placeholder(id: number, name: string, ph: string, box: [number, number, number, number] | undefined, texts: string[], pPr = ''): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr>${box ? xfrm(...box) : ''}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${texts.length ? paragraphs(texts, '', pPr) : '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody></p:sp>`;
}

function textBox(id: number, box: [number, number, number, number], text: string, size: number): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(...box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" rtlCol="0"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="${size}" i="1" dirty="0"/><a:t>${xmlEscape(text)}</a:t></a:r></a:p></p:txBody></p:sp>`;
}

/** Centred, without a bullet: for the title slide. */
const CENTERED = '<a:pPr marL="0" indent="0" algn="ctr"><a:buNone/></a:pPr>';
const TITLE_BOX: [number, number, number, number] = [838_200, 365_125, 10_515_600, 1_325_563];
const BODY_BOX: [number, number, number, number] = [838_200, 1_825_625, 10_515_600, 4_351_338];

function tableFrame(id: number, columns: string[], rows: string[][]): string {
  const [x, y, cx] = BODY_BOX;
  const colW = Math.floor(cx / columns.length);
  const rowH = 370_840;
  const size = rows.length > 12 ? 1000 : rows.length > 7 ? 1200 : 1400;
  const line = (tag: string) => `<a:${tag} w="6350"><a:solidFill><a:srgbClr val="9CA3AF"/></a:solidFill></a:${tag}>`;
  const cell = (text: string, header: boolean) =>
    `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="${size}"${header ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="111827"/></a:solidFill></a:rPr><a:t>${xmlEscape(text)}</a:t></a:r></a:p></a:txBody><a:tcPr>${line('lnL')}${line('lnR')}${line('lnT')}${line('lnB')}<a:solidFill><a:srgbClr val="${header ? 'E5E7EB' : 'FFFFFF'}"/></a:solidFill></a:tcPr></a:tc>`;
  const row = (cells: string[], header: boolean) => `<a:tr h="${rowH}">${columns.map((_, i) => cell(cells[i] ?? '', header)).join('')}</a:tr>`;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${colW * columns.length}" cy="${rowH * (rows.length + 1)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${columns.map(() => `<a:gridCol w="${colW}"/>`).join('')}</a:tblGrid>${row(columns, true)}${rows.map((r) => row(r, false)).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function picture(id: number, relId: string, png: PngImage, description: string, maxHeight: number): string {
  const [x, y, cx] = BODY_BOX;
  const scale = Math.min(cx / png.width, maxHeight / png.height);
  const w = png.width * scale;
  const h = png.height * scale;
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}" descr="${xmlEscape(description)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(x + (cx - w) / 2, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

const slideXml = (shapes: string) => `${XML_HEADER}<p:sld ${NS}><p:cSld><p:spTree>${GROUP}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

function themeXml(name: string): string {
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const ln = (w: number) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>`;
  const font = (face: string) => `<a:latin typeface="${face}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  return `${XML_HEADER}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${name}"><a:themeElements><a:clrScheme name="cortexchat"><a:dk1><a:srgbClr val="111827"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="F59E0B"/></a:accent2><a:accent3><a:srgbClr val="10B981"/></a:accent3><a:accent4><a:srgbClr val="EF4444"/></a:accent4><a:accent5><a:srgbClr val="8B5CF6"/></a:accent5><a:accent6><a:srgbClr val="06B6D4"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="cortexchat"><a:majorFont>${font('Calibri')}</a:majorFont><a:minorFont>${font('Calibri')}</a:minorFont></a:fontScheme><a:fmtScheme name="cortexchat"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${ln(6350)}${ln(12700)}${ln(19050)}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

const CLR_MAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

function masterXml(): string {
  const level = (n: number, indent: number, size: number) =>
    `<a:lvl${n}pPr marL="${indent}" indent="-228600" algn="l"><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="${size}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl${n}pPr>`;
  return `${XML_HEADER}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}${placeholder(2, 'Title Placeholder', 'type="title"', TITLE_BOX, ['Title'])}${placeholder(3, 'Text Placeholder', 'type="body" idx="1"', BODY_BOX, ['Text'])}</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${level(1, 228_600, 2400)}${level(2, 685_800, 2000)}${level(3, 1_143_000, 1800)}</p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
}

const CENTER_TITLE: [number, number, number, number] = [1_524_000, 1_122_363, 9_144_000, 2_387_600];
const SUBTITLE: [number, number, number, number] = [1_524_000, 3_602_038, 9_144_000, 1_655_762];

function layoutXml(kind: 'title' | 'obj'): string {
  const shapes =
    kind === 'title'
      ? `${placeholder(2, 'Title', 'type="ctrTitle"', CENTER_TITLE, ['Title'])}${placeholder(3, 'Subtitle', 'type="subTitle" idx="1"', SUBTITLE, ['Subtitle'])}`
      : `${placeholder(2, 'Title', 'type="title"', undefined, ['Title'])}${placeholder(3, 'Content', 'idx="1"', undefined, ['Text'])}`;
  return `${XML_HEADER}<p:sldLayout ${NS} type="${kind}" preserve="1"><p:cSld name="${kind === 'title' ? 'Title Slide' : 'Title and Content'}"><p:spTree>${GROUP}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

function notesMasterXml(): string {
  return `${XML_HEADER}<p:notesMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(685_800, 1_143_000, 5_486_400, 3_086_100)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp>${placeholder(3, 'Notes Placeholder', 'type="body" sz="quarter" idx="3"', [685_800, 4_400_550, 5_486_400, 3_600_450], ['Notes'])}</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/></p:notesMaster>`;
}

function notesSlideXml(text: string): string {
  return `${XML_HEADER}<p:notes ${NS}><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>${placeholder(3, 'Notes Placeholder', 'type="body" idx="1"', undefined, text.split(/\n{2,}/))}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

export async function generatePptx(spec: PresentationSpec): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const warnings: string[] = [];
  const files: Record<string, Uint8Array> = {};
  const put = (path: string, xml: string) => {
    files[path] = strToU8(xml);
  };
  // The deck always opens with its title slide.
  const slides: SlideSpec[] = spec.slides[0]?.layout === 'title' ? spec.slides : [{ layout: 'title', title: spec.title, ...(spec.subtitle ? { subtitle: spec.subtitle } : {}) }, ...spec.slides];
  const hasNotes = slides.some((s) => s.notes);
  let media = 0;

  for (const [index, slide] of slides.entries()) {
    const n = index + 1;
    const slideRels: Array<[string, string, string]> = [['rId1', 'slideLayout', `../slideLayouts/slideLayout${slide.layout === 'title' ? 1 : 2}.xml`]];
    let shapes: string;
    if (slide.layout === 'title') {
      shapes = `${placeholder(2, 'Title', 'type="ctrTitle"', undefined, [slide.title], CENTERED)}${slide.subtitle ? placeholder(3, 'Subtitle', 'type="subTitle" idx="1"', undefined, [slide.subtitle], CENTERED) : ''}`;
    } else {
      shapes = placeholder(2, 'Title', 'type="title"', undefined, [slide.title]);
      if (slide.layout === 'content') {
        shapes += placeholder(3, 'Content', 'idx="1"', undefined, slide.bullets);
      } else if (slide.layout === 'table') {
        shapes += tableFrame(4, slide.columns, slide.rows);
      } else {
        const png = slide.layout === 'chart' ? await svgToPng(renderChartSvg(slide.chart, { width: 1000, height: 420 })) : await resolveImage(slide);
        const caption = slide.layout === 'image' ? slide.caption : undefined;
        media++;
        files[`ppt/media/image${media}.png`] = png.bytes;
        slideRels.push(['rId2', 'image', `../media/image${media}.png`]);
        shapes += picture(4, 'rId2', png, slide.layout === 'chart' ? (slide.chart.title ?? 'Chart') : (caption ?? 'Image'), BODY_BOX[3] - (caption ? 420_000 : 0));
        if (caption) shapes += textBox(5, [BODY_BOX[0], BODY_BOX[1] + BODY_BOX[3] - 380_000, BODY_BOX[2], 380_000], caption, 1400);
      }
    }
    if (slide.notes) {
      slideRels.push([`rId${slideRels.length + 1}`, 'notesSlide', `../notesSlides/notesSlide${n}.xml`]);
      put(`ppt/notesSlides/notesSlide${n}.xml`, notesSlideXml(slide.notes));
      put(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, rels([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', `../slides/slide${n}.xml`]]));
    }
    put(`ppt/slides/slide${n}.xml`, slideXml(shapes));
    put(`ppt/slides/_rels/slide${n}.xml.rels`, rels(slideRels));
  }

  put('ppt/slideMasters/slideMaster1.xml', masterXml());
  put('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'slideLayout', '../slideLayouts/slideLayout2.xml'], ['rId3', 'theme', '../theme/theme1.xml']]));
  put('ppt/slideLayouts/slideLayout1.xml', layoutXml('title'));
  put('ppt/slideLayouts/slideLayout2.xml', layoutXml('obj'));
  for (const i of [1, 2]) put(`ppt/slideLayouts/_rels/slideLayout${i}.xml.rels`, rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
  put('ppt/theme/theme1.xml', themeXml('cortexchat'));
  if (hasNotes) {
    put('ppt/notesMasters/notesMaster1.xml', notesMasterXml());
    put('ppt/notesMasters/_rels/notesMaster1.xml.rels', rels([['rId1', 'theme', '../theme/theme2.xml']]));
    put('ppt/theme/theme2.xml', themeXml('cortexchat notes'));
  }

  const presRels: Array<[string, string, string]> = [['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml']];
  slides.forEach((_, i) => presRels.push([`rId${i + 2}`, 'slide', `slides/slide${i + 1}.xml`]));
  const themeRel = `rId${slides.length + 2}`;
  presRels.push([themeRel, 'theme', 'theme/theme1.xml']);
  const notesRel = `rId${slides.length + 3}`;
  if (hasNotes) presRels.push([notesRel, 'notesMaster', 'notesMasters/notesMaster1.xml']);
  put(
    'ppt/presentation.xml',
    `${XML_HEADER}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${hasNotes ? `<p:notesMasterIdLst><p:notesMasterId r:id="${notesRel}"/></p:notesMasterIdLst>` : ''}<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  put('ppt/_rels/presentation.xml.rels', rels(presRels));
  put(
    '_rels/.rels',
    `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
  );
  put(
    'docProps/core.xml',
    `${XML_HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(spec.title)}</dc:title><dc:creator>${xmlEscape(spec.author ?? 'cortexchat')}</dc:creator></cp:coreProperties>`,
  );
  const P = 'application/vnd.openxmlformats-officedocument.presentationml';
  const overrides: Array<[string, string]> = [
    ['/ppt/presentation.xml', `${P}.presentation.main+xml`],
    ['/ppt/slideMasters/slideMaster1.xml', `${P}.slideMaster+xml`],
    ['/ppt/slideLayouts/slideLayout1.xml', `${P}.slideLayout+xml`],
    ['/ppt/slideLayouts/slideLayout2.xml', `${P}.slideLayout+xml`],
    ['/ppt/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'],
    ['/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'],
    ...slides.map((_, i): [string, string] => [`/ppt/slides/slide${i + 1}.xml`, `${P}.slide+xml`]),
  ];
  if (hasNotes) {
    overrides.push(['/ppt/notesMasters/notesMaster1.xml', `${P}.notesMaster+xml`], ['/ppt/theme/theme2.xml', 'application/vnd.openxmlformats-officedocument.theme+xml']);
    slides.forEach((s, i) => {
      if (s.notes) overrides.push([`/ppt/notesSlides/notesSlide${i + 1}.xml`, `${P}.notesSlide+xml`]);
    });
  }
  put(
    '[Content_Types].xml',
    `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join('')}</Types>`,
  );
  // [Content_Types].xml first, as the packaging convention expects.
  const ordered: Record<string, Uint8Array> = { '[Content_Types].xml': files['[Content_Types].xml']! };
  for (const [k, v] of Object.entries(files)) if (k !== '[Content_Types].xml') ordered[k] = v;
  return { bytes: zipSync(ordered, { level: 6 }), warnings };
}
