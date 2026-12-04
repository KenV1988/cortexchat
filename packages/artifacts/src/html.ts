import { htmlEscape } from './xml.js';

/**
 * An allow-list HTML sanitiser. The output is rebuilt from the parsed
 * tokens — nothing of the input markup is passed through as-is — so what
 * comes out can only contain the elements and attributes named here.
 * Scripts, styles, frames, forms, event handlers and every reference that
 * would load something from elsewhere are dropped.
 */

const ALLOWED = new Set(
  'a abbr article aside b blockquote br caption cite code col colgroup dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul'.split(' '),
);
const VOID = new Set(['br', 'hr', 'img', 'col']);
/** Elements whose whole content is dropped, not just the tags. */
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'svg', 'math', 'head', 'title', 'frameset', 'applet', 'audio', 'video', 'canvas', 'form', 'select', 'textarea', 'button']);
const GLOBAL_ATTRS = new Set(['title', 'lang', 'dir']);
const ATTRS: Record<string, Set<string>> = {
  a: new Set(['href']),
  img: new Set(['src', 'alt', 'width', 'height']),
  td: new Set(['colspan', 'rowspan']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  ol: new Set(['start']),
  time: new Set(['datetime']),
  col: new Set(['span']),
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => safeCodePoint(Number(d)))
    .replace(/&(lt|gt|quot|apos|amp|nbsp|colon|tab|newline);/gi, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', nbsp: '\u00a0', colon: ':', tab: '\t', newline: '\n' })[n.toLowerCase()] ?? '');
}
function safeCodePoint(n: number): string {
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
}

function safeUrl(tag: string, name: string, raw: string): string | undefined {
   
  const value = decodeEntities(raw).replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, '');
  if (tag === 'a' && name === 'href') return /^(https?:\/\/|mailto:|#)/i.test(value) ? decodeEntities(raw).trim() : undefined;
  // Images: only data embedded in the file itself. A remote image would be fetched when the file is opened.
  if (tag === 'img' && name === 'src') return /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(value) ? value : undefined;
  return undefined;
}

interface Tag {
  name: string;
  closing: boolean;
  attrs: Array<[string, string]>;
  end: number;
}

/** Parses one tag starting at `<`. Returns undefined when the text there is not a tag. */
function readTag(html: string, start: number): Tag | undefined {
  const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(start, start + 80));
  if (!m) return undefined;
  let i = start + m[0].length;
  const attrs: Array<[string, string]> = [];
  for (;;) {
    while (i < html.length && /[\s/]/.test(html[i]!)) i++;
    if (i >= html.length) return undefined;
    if (html[i] === '>') return { name: m[2]!.toLowerCase(), closing: m[1] === '/', attrs, end: i + 1 };
    const nameStart = i;
    while (i < html.length && !/[\s=>/]/.test(html[i]!)) i++;
    const name = html.slice(nameStart, i).toLowerCase();
    if (!name) return undefined;
    while (i < html.length && /\s/.test(html[i]!)) i++;
    let value = '';
    if (html[i] === '=') {
      i++;
      while (i < html.length && /\s/.test(html[i]!)) i++;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        if (close < 0) return undefined;
        value = html.slice(i + 1, close);
        i = close + 1;
      } else {
        const valueStart = i;
        while (i < html.length && !/[\s>]/.test(html[i]!)) i++;
        value = html.slice(valueStart, i);
      }
    }
    attrs.push([name, value]);
  }
}

export interface SanitizeResult {
  html: string;
  /** What was taken out, by kind, for the user to see. */
  removed: string[];
}

export function sanitizeHtmlFragment(input: string): SanitizeResult {
  const removed = new Set<string>();
  const out: string[] = [];
  const open: string[] = [];
  let i = 0;
  const html = input.replace(/\u0000/g, '');
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out.push(htmlEscape(decodeEntities(html.slice(i))));
      break;
    }
    if (lt > i) out.push(htmlEscape(decodeEntities(html.slice(i, lt))));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const tag = readTag(html, lt);
    if (!tag) {
      out.push('&lt;');
      i = lt + 1;
      continue;
    }
    i = tag.end;
    if (DROP_WITH_CONTENT.has(tag.name)) {
      removed.add(`<${tag.name}>`);
      if (!tag.closing) {
        const close = new RegExp(`</${tag.name}\\s*>`, 'i').exec(html.slice(i));
        i = close ? i + close.index + close[0].length : html.length;
      }
      continue;
    }
    if (!ALLOWED.has(tag.name)) {
      if (!['html', 'body', 'tbody', 'font', 'center', 'label'].includes(tag.name)) removed.add(`<${tag.name}>`);
      continue;
    }
    if (tag.closing) {
      const at = open.lastIndexOf(tag.name);
      if (at >= 0) while (open.length > at) out.push(`</${open.pop()}>`);
      continue;
    }
    const kept: string[] = [];
    for (const [name, value] of tag.attrs) {
      if (name.startsWith('on')) {
        removed.add('event handlers');
        continue;
      }
      if (name === 'href' || name === 'src') {
        const url = safeUrl(tag.name, name, value);
        if (url === undefined) removed.add(name === 'src' ? 'references to outside resources' : 'unsafe links');
        else kept.push(`${name}="${htmlEscape(url)}"`);
        continue;
      }
      if (name === 'style' || name === 'srcset' || name === 'class' || name === 'id') {
        if (name === 'style' || name === 'srcset') removed.add(name === 'style' ? 'inline styles' : 'references to outside resources');
        continue;
      }
      if (GLOBAL_ATTRS.has(name) || ATTRS[tag.name]?.has(name)) kept.push(`${name}="${htmlEscape(decodeEntities(value))}"`);
    }
    if (tag.name === 'a') kept.push('rel="noopener noreferrer nofollow"');
    out.push(`<${tag.name}${kept.length ? ` ${kept.join(' ')}` : ''}>`);
    if (!VOID.has(tag.name)) open.push(tag.name);
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return { html: out.join(''), removed: [...removed] };
}

export const HTML_STYLE = 'body{font-family:system-ui,-apple-system,"Segoe UI",Arial,sans-serif;line-height:1.5;max-width:50rem;margin:2rem auto;padding:0 1rem;color:#111827}table{border-collapse:collapse;margin:1rem 0}th,td{border:1px solid #9ca3af;padding:.3rem .6rem;text-align:left;vertical-align:top}th{background:#e5e7eb}img{max-width:100%}pre{background:#f3f4f6;padding:.6rem;overflow:auto}figcaption,caption{font-style:italic;color:#4b5563}';

/** A complete, self-contained page: no scripts can run in it and nothing is loaded from anywhere. */
export function htmlPage(title: string, body: string, language = 'en'): string {
  return `<!doctype html>
<html lang="${htmlEscape(language)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlEscape(title)}</title>
<style>${HTML_STYLE}</style>
</head>
<body>
${body}
</body>
</html>
`;
}
