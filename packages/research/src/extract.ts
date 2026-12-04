import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import type { DocumentBlock, DocumentLink, SourceLocator } from '@cortexchat/core';

/**
 * Turns the HTML of a retrieved page into structured, citable content.
 *
 * Nothing in the page runs: the HTML is parsed into an inert tree, and
 * scripts, styles, frames, comments and anything the page hides from a
 * human reader are removed before text is taken. Hidden text is a common
 * carrier of instructions aimed at an assistant, so the number of removed
 * hidden elements is reported.
 *
 * Everything returned is untrusted text.
 */

export interface WebPage {
  url: string;
  /** From <link rel="canonical">, when it is an http(s) address. */
  canonicalUrl?: string;
  /** True when the canonical address is on another origin than the page. */
  canonicalCrossOrigin?: boolean;
  title: string;
  author?: string;
  siteName?: string;
  language?: string;
  /** ISO 8601, only when the page states it in its markup. */
  publishedAt?: string;
  modifiedAt?: string;
  /** Which tag each date came from, e.g. "published: meta article:published_time". */
  dateSources: string[];
  headings: Array<{ level: number; text: string }>;
  blocks: DocumentBlock[];
  links: DocumentLink[];
  /** Main content as plain text, bounded. */
  text: string;
  /** True when `text` was cut at the limit. */
  truncated: boolean;
  /** Elements removed because the page hides them from a reader. */
  hiddenRemoved: number;
}

export interface ExtractOptions {
  maxTextChars?: number;
  maxBlocks?: number;
  maxLinks?: number;
  maxTableRows?: number;
  maxTableColumns?: number;
  /** HTML larger than this (characters) is cut before parsing. */
  maxHtmlChars?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type El = any;

const DROP = 'script,style,noscript,iframe,frame,frameset,object,embed,applet,template,svg,canvas,audio,video,form,input,button,select,textarea,dialog,link[rel="stylesheet"]';
const HIDDEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|font-size\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|$|!)|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$|!)|(?:height|width|max-height|max-width)\s*:\s*0(?:px)?\s*(?:;|$|!)|text-indent\s*:\s*-\d{3,}|(?:left|top)\s*:\s*-\d{4,}px|clip\s*:\s*rect\(\s*0)/i;
const HIDDEN_CLASS = /(?:^|\s)(?:sr-only|visually-hidden|screen-reader-text|hidden|d-none|invisible|u-hidden)(?:\s|$)/i;

const clean = (s: string | null | undefined): string => (s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f​-‏‪-‮⁠-⁤﻿]/g, '').replace(/\s+/g, ' ').trim();

/** An ISO date from a machine-readable attribute value, or undefined. Free text ("last Tuesday") is not parsed. */
export function normalizeDate(value: string | null | undefined): string | undefined {
  const v = (value ?? '').trim();
  if (!v || v.length > 64) return undefined;
  if (!/^\d{4}-\d{2}(-\d{2})?([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/.test(v) && !/^[A-Za-z]{3},? \d{1,2} [A-Za-z]{3} \d{4} \d{2}:\d{2}(:\d{2})? (GMT|UTC|[+-]\d{4})$/.test(v) && !/^\d{4}\/\d{2}\/\d{2}$/.test(v)) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const t = Date.parse(`${v}T00:00:00Z`);
    return Number.isNaN(t) ? undefined : v;
  }
  if (/^\d{4}-\d{2}$/.test(v)) return v;
  const withZone = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v) ? `${v.replace(' ', 'T')}Z` : v.replace(/^(\d{4})\/(\d{2})\/(\d{2})$/, '$1-$2-$3T00:00:00Z');
  const t = Date.parse(withZone);
  if (Number.isNaN(t)) return undefined;
  const year = new Date(t).getUTCFullYear();
  if (year < 1990 || year > 2100) return undefined;
  return /^\d{4}\/\d{2}\/\d{2}$/.test(v) ? new Date(t).toISOString().slice(0, 10) : new Date(t).toISOString();
}

function httpUrl(value: string | null | undefined, base: string): string | undefined {
  if (!value) return undefined;
  try {
    const u = new URL(value.trim(), base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    if (u.username || u.password) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

/** Above this nesting depth the readability pass is skipped (its cost is quadratic in depth). */
const MAX_READABILITY_DEPTH = 256;
/** How deep the block walk descends before it takes the rest of a branch as one paragraph. */
const MAX_VISIT_DEPTH = 60;

/** Deepest element nesting in the document, in one pass over the elements in document order. */
function nestingDepth(document: El): number {
  const depths = new Map<unknown, number>();
  let max = 0;
  for (const el of document.querySelectorAll('*')) {
    const depth = (depths.get(el.parentNode) ?? 0) + 1;
    depths.set(el, depth);
    if (depth > max) max = depth;
  }
  return max;
}

function removeHidden(document: El): number {
  let removed = 0;
  // An explicit stack, not recursion: a page nested tens of thousands of
  // elements deep must not end the extraction with a stack overflow.
  const pending: El[] = document.documentElement ? [document.documentElement] : [];
  while (pending.length > 0) {
    const node = pending.pop()!;
    for (const child of [...(node.childNodes ?? [])]) {
      if (child.nodeType === 8) {
        child.remove?.();
        continue;
      }
      if (child.nodeType !== 1) continue;
      const style = child.getAttribute?.('style') ?? '';
      const hidden =
        child.hasAttribute?.('hidden') ||
        child.getAttribute?.('aria-hidden') === 'true' ||
        (style && HIDDEN_STYLE.test(style)) ||
        HIDDEN_CLASS.test(child.getAttribute?.('class') ?? '') ||
        (child.tagName === 'INPUT' && child.getAttribute?.('type') === 'hidden');
      if (hidden) {
        if (clean(child.textContent).length > 0) removed++;
        child.remove();
        continue;
      }
      pending.push(child);
    }
  }
  return removed;
}

function jsonLdDates(document: El): { published?: string; modified?: string; author?: string } {
  const out: { published?: string; modified?: string; author?: string } = {};
  let budget = 2000;
  const visit = (value: unknown, depth: number): void => {
    if (depth > 6 || budget-- <= 0 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const v of value.slice(0, 50)) visit(v, depth + 1);
      return;
    }
    const o = value as Record<string, unknown>;
    if (!out.published && typeof o.datePublished === 'string') {
      const d = normalizeDate(o.datePublished);
      if (d) out.published = d;
    }
    if (!out.modified && typeof o.dateModified === 'string') {
      const d = normalizeDate(o.dateModified);
      if (d) out.modified = d;
    }
    if (!out.author && o.author !== undefined && (typeof o.datePublished === 'string' || typeof o.headline === 'string')) {
      const a = Array.isArray(o.author) ? o.author[0] : o.author;
      const name = typeof a === 'string' ? a : a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string' ? (a as { name: string }).name : undefined;
      if (name) out.author = clean(name).slice(0, 200);
    }
    if (o['@graph'] !== undefined) visit(o['@graph'], depth + 1);
    if (o.mainEntity !== undefined) visit(o.mainEntity, depth + 1);
    if (o.mainEntityOfPage !== undefined) visit(o.mainEntityOfPage, depth + 1);
  };
  for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 10)) {
    const text = String(script.textContent ?? '');
    if (text.length > 200_000) continue;
    try {
      visit(JSON.parse(text), 0);
    } catch {
      /* malformed JSON-LD is ignored */
    }
  }
  return out;
}

function metaContent(document: El, selectors: string[]): { value: string; selector: string } | undefined {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    const value = el?.getAttribute?.('content');
    if (value) return { value: String(value), selector };
  }
  return undefined;
}

function tableBlock(table: El, locator: SourceLocator, maxRows: number, maxCols: number): DocumentBlock | undefined {
  const rows: string[][] = [];
  let header: string[] | undefined;
  for (const tr of [...table.querySelectorAll('tr')]) {
    // Rows of a nested table belong to that table.
    let owner = tr.parentNode;
    while (owner && owner.tagName !== 'TABLE') owner = owner.parentNode;
    if (owner !== table) continue;
    const cells = [...tr.children].filter((c: El) => c.tagName === 'TD' || c.tagName === 'TH');
    if (cells.length === 0) continue;
    const texts = cells.slice(0, maxCols).map((c: El) => clean(c.textContent).slice(0, 500));
    if (!header && cells.every((c: El) => c.tagName === 'TH')) header = texts;
    else rows.push(texts);
    if (rows.length >= maxRows) break;
  }
  if (!header && rows.length > 1) header = rows.shift();
  if (!header || rows.length === 0) return undefined;
  const caption = clean(table.querySelector('caption')?.textContent).slice(0, 300);
  return { type: 'table', columns: header, rows, ...(caption ? { caption } : {}), locator };
}

export function extractPage(html: string, baseUrl: string, options: ExtractOptions = {}): WebPage {
  const maxText = options.maxTextChars ?? 60_000;
  const maxBlocks = options.maxBlocks ?? 600;
  const maxLinks = options.maxLinks ?? 200;
  const maxRows = options.maxTableRows ?? 60;
  const maxCols = options.maxTableColumns ?? 12;
  const source = html.length > (options.maxHtmlChars ?? 4_000_000) ? html.slice(0, options.maxHtmlChars ?? 4_000_000) : html;

  let { document } = parseHTML(source) as { document: El };
  // A fragment without an <html> element gets one, so the rest can rely on a document tree.
  // The parser takes the first element as the root whatever it is, so a page that starts with <div> or <p> would lose
  // its text when the body is looked for.
  if (document.documentElement?.tagName !== 'HTML') {
    ({ document } = parseHTML(`<!doctype html><html><head></head><body>${source.replace(/^\s*<!doctype[^>]*>/i, '')}</body></html>`) as { document: El });
  }

  // ---- metadata (read before anything is removed) ----
  const dateSources: string[] = [];
  const ld = jsonLdDates(document);
  let publishedAt: string | undefined;
  let modifiedAt: string | undefined;

  const pubMeta = metaContent(document, [
    'meta[property="article:published_time"]',
    'meta[name="article:published_time"]',
    'meta[itemprop="datePublished"]',
    'meta[name="pubdate"]',
    'meta[name="publishdate"]',
    'meta[name="date"]',
    'meta[name="dc.date"]',
    'meta[name="DC.date"]',
    'meta[name="dc.date.issued"]',
    'meta[name="dcterms.created"]',
    'meta[name="dcterms.date"]',
  ]);
  if (pubMeta) {
    const d = normalizeDate(pubMeta.value);
    if (d) {
      publishedAt = d;
      dateSources.push(`published: ${pubMeta.selector}`);
    }
  }
  if (!publishedAt && ld.published) {
    publishedAt = ld.published;
    dateSources.push('published: JSON-LD datePublished');
  }
  if (!publishedAt) {
    const el = document.querySelector('[itemprop="datePublished"][datetime], [itemprop="datePublished"][content]');
    const d = normalizeDate(el?.getAttribute?.('datetime') ?? el?.getAttribute?.('content'));
    if (d) {
      publishedAt = d;
      dateSources.push('published: microdata datePublished');
    }
  }
  if (!publishedAt) {
    const el = document.querySelector('time[pubdate][datetime]');
    const d = normalizeDate(el?.getAttribute?.('datetime'));
    if (d) {
      publishedAt = d;
      dateSources.push('published: <time pubdate>');
    }
  }

  const modMeta = metaContent(document, [
    'meta[property="article:modified_time"]',
    'meta[name="article:modified_time"]',
    'meta[property="og:updated_time"]',
    'meta[itemprop="dateModified"]',
    'meta[name="last-modified"]',
    'meta[http-equiv="last-modified"]',
    'meta[name="dcterms.modified"]',
    'meta[name="dc.date.modified"]',
  ]);
  if (modMeta) {
    const d = normalizeDate(modMeta.value);
    if (d) {
      modifiedAt = d;
      dateSources.push(`modified: ${modMeta.selector}`);
    }
  }
  if (!modifiedAt && ld.modified) {
    modifiedAt = ld.modified;
    dateSources.push('modified: JSON-LD dateModified');
  }
  if (!modifiedAt) {
    const el = document.querySelector('[itemprop="dateModified"][datetime], [itemprop="dateModified"][content]');
    const d = normalizeDate(el?.getAttribute?.('datetime') ?? el?.getAttribute?.('content'));
    if (d) {
      modifiedAt = d;
      dateSources.push('modified: microdata dateModified');
    }
  }

  const canonicalRaw = document.querySelector('link[rel="canonical"]')?.getAttribute?.('href');
  const canonicalUrl = httpUrl(canonicalRaw, baseUrl);
  let canonicalCrossOrigin = false;
  if (canonicalUrl) {
    try {
      canonicalCrossOrigin = new URL(canonicalUrl).origin !== new URL(baseUrl).origin;
    } catch {
      canonicalCrossOrigin = true;
    }
  }

  const metaTitle = metaContent(document, ['meta[property="og:title"]', 'meta[name="twitter:title"]'])?.value;
  const metaAuthor = metaContent(document, ['meta[name="author"]', 'meta[property="article:author"]', 'meta[name="dc.creator"]', 'meta[name="DC.creator"]'])?.value;
  const siteName = clean(metaContent(document, ['meta[property="og:site_name"]', 'meta[name="application-name"]'])?.value).slice(0, 200);
  const language = clean(document.documentElement?.getAttribute?.('lang') ?? metaContent(document, ['meta[http-equiv="content-language"]', 'meta[name="language"]'])?.value).slice(0, 20);
  const docTitle = clean(document.querySelector('title')?.textContent);

  // ---- remove what a reader does not see, then everything active ----
  const hiddenRemoved = removeHidden(document);
  for (const el of [...document.querySelectorAll(DROP)]) el.remove();
  for (const el of [...document.querySelectorAll('*')]) {
    for (const attr of [...(el.attributes ?? [])]) {
      const name = String(attr.name).toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc') el.removeAttribute(attr.name);
    }
  }

  // ---- main content ----
  let articleHtml: string | undefined;
  let articleTitle: string | undefined;
  let byline: string | undefined;
  try {
    // Readability's cost grows with the square of the nesting depth: a small
    // page of some thousand nested elements would hold the process for
    // seconds to minutes. No article is nested that deep, so such a page
    // goes straight to the plain walk below.
    if (nestingDepth(document) > MAX_READABILITY_DEPTH) throw new Error('nested too deeply');
    const copy = parseHTML(String(document.toString())) as { document: El };
    const article = new Readability(copy.document, { charThreshold: 200, keepClasses: true }).parse();
    if (article?.content && clean(article.textContent).length >= 200) {
      articleHtml = article.content;
      articleTitle = article.title ?? undefined;
      byline = article.byline ?? undefined;
    }
  } catch {
    /* fall back to the whole body */
  }
  let root: El;
  if (articleHtml) root = (parseHTML(`<!doctype html><html><body>${articleHtml}</body></html>`) as { document: El }).document.body;
  else {
    for (const el of [...document.querySelectorAll('nav,header,footer,aside,[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"]')]) el.remove();
    root = document.querySelector('main,[role="main"],article') ?? document.body ?? document.documentElement;
  }

  const blocks: DocumentBlock[] = [];
  const headings: Array<{ level: number; text: string }> = [];
  const links: DocumentLink[] = [];
  const seenLinks = new Set<string>();
  const section: string[] = [];
  const sectionLevels: number[] = [];
  const locator = (): SourceLocator => ({ block: blocks.length + 1, ...(section.length ? { section: [...section] } : {}) });

  const collectLinks = (el: El, loc: SourceLocator): void => {
    if (links.length >= maxLinks) return;
    const anchors = el.tagName === 'A' ? [el] : [...(el.querySelectorAll?.('a[href]') ?? [])];
    for (const a of anchors) {
      if (links.length >= maxLinks) return;
      const url = httpUrl(a.getAttribute('href'), baseUrl);
      if (!url || seenLinks.has(url)) continue;
      seenLinks.add(url);
      links.push({ text: clean(a.textContent).slice(0, 200), url, locator: loc });
    }
  };

  const BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'PRE', 'BLOCKQUOTE', 'DL', 'FIGCAPTION']);
  const hasBlockChild = (el: El): boolean => [...(el.children ?? [])].some((c: El) => BLOCK_TAGS.has(c.tagName) || ['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'FIGURE', 'LI', 'TR'].includes(c.tagName));

  const visit = (el: El, depth: number): void => {
    if (!el || blocks.length >= maxBlocks) return;
    const tag: string = el.tagName ?? '';
    if (depth > MAX_VISIT_DEPTH) {
      // Too deep to keep descending: keep the text as one paragraph rather than drop it.
      const text = clean(el.textContent).slice(0, 6000);
      if (text.length >= 2) {
        const loc = locator();
        blocks.push({ type: 'paragraph', text, locator: loc });
        collectLinks(el, loc);
      }
      return;
    }
    if (/^H[1-6]$/.test(tag)) {
      const text = clean(el.textContent).slice(0, 300);
      if (!text) return;
      const level = Number(tag[1]);
      while (sectionLevels.length && sectionLevels[sectionLevels.length - 1]! >= level) {
        sectionLevels.pop();
        section.pop();
      }
      const loc = locator();
      blocks.push({ type: 'heading', level, text, locator: loc });
      headings.push({ level, text });
      section.push(text);
      sectionLevels.push(level);
      collectLinks(el, loc);
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      const items = [...el.children].filter((c: El) => c.tagName === 'LI').map((li: El) => clean(li.textContent).slice(0, 1000)).filter(Boolean).slice(0, 100);
      if (items.length) {
        const loc = locator();
        blocks.push({ type: 'list', ordered: tag === 'OL', items, locator: loc });
        collectLinks(el, loc);
      }
      return;
    }
    if (tag === 'TABLE') {
      const loc = locator();
      const block = tableBlock(el, loc, maxRows, maxCols);
      if (block) {
        blocks.push(block);
        collectLinks(el, loc);
      } else for (const child of [...el.querySelectorAll('td,th')]) visit(child, depth + 1);
      return;
    }
    if (tag === 'PRE') {
      const text = String(el.textContent ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trimEnd().slice(0, 8000);
      if (text.trim()) {
        const lang = /(?:language|lang)-([a-z0-9+#-]+)/i.exec(`${el.getAttribute?.('class') ?? ''} ${el.querySelector?.('code')?.getAttribute?.('class') ?? ''}`)?.[1];
        blocks.push({ type: 'code', ...(lang ? { language: lang.toLowerCase() } : {}), text, locator: locator() });
      }
      return;
    }
    if (tag === 'FIGCAPTION') {
      const text = clean(el.textContent).slice(0, 500);
      if (text) blocks.push({ type: 'caption', text, locator: locator() });
      return;
    }
    if (tag === 'P' || tag === 'BLOCKQUOTE' || tag === 'DT' || tag === 'DD' || tag === 'TD' || tag === 'TH' || !hasBlockChild(el)) {
      if ((tag === 'BLOCKQUOTE' || tag === 'TD' || tag === 'TH') && hasBlockChild(el)) {
        for (const child of [...el.children]) visit(child, depth + 1);
        return;
      }
      const text = clean(el.textContent).slice(0, 6000);
      if (text.length >= 2) {
        const loc = locator();
        blocks.push({ type: 'paragraph', text, locator: loc });
        collectLinks(el, loc);
      }
      return;
    }
    for (const child of [...el.children]) visit(child, depth + 1);
  };
  if (root) for (const child of [...(root.children ?? [])]) visit(child, 0);
  if (blocks.length === 0 && root) {
    const text = clean(root.textContent).slice(0, 6000);
    if (text) blocks.push({ type: 'paragraph', text, locator: { block: 1 } });
  }

  const lines: string[] = [];
  for (const b of blocks) {
    if (b.type === 'heading') lines.push(`${'#'.repeat(Math.min(6, b.level))} ${b.text}`);
    else if (b.type === 'paragraph' || b.type === 'caption') lines.push(b.text);
    else if (b.type === 'list') lines.push(b.items.map((item, i) => `${b.ordered ? `${i + 1}.` : '-'} ${item}`).join('\n'));
    else if (b.type === 'table') lines.push([b.caption ?? '', b.columns.join(' | '), ...b.rows.map((r) => r.join(' | '))].filter(Boolean).join('\n'));
    else if (b.type === 'code') lines.push(b.text);
  }
  const full = lines.join('\n\n');
  const truncated = full.length > maxText;

  const title = clean(metaTitle).slice(0, 300) || clean(articleTitle).slice(0, 300) || docTitle.slice(0, 300) || (headings[0]?.text ?? '');
  const author = clean(metaAuthor).slice(0, 200) || ld.author || clean(byline).slice(0, 200);
  // An author meta that is a profile URL says nothing readable.
  const authorText = author && !/^https?:\/\//i.test(author) ? author : undefined;

  return {
    url: baseUrl,
    ...(canonicalUrl ? { canonicalUrl, canonicalCrossOrigin } : {}),
    title,
    ...(authorText ? { author: authorText } : {}),
    ...(siteName ? { siteName } : {}),
    ...(language ? { language } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(modifiedAt ? { modifiedAt } : {}),
    dateSources,
    headings,
    blocks,
    links,
    text: truncated ? full.slice(0, maxText) : full,
    truncated,
    hiddenRemoved,
  };
}
