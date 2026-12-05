/**
 * Prepares reply text for math rendering (remark-math + KaTeX). Pure and
 * deterministic; no model is involved.
 *
 * - `\(…\)` becomes inline math and `\[…\]` display math (remark-math only
 *   knows dollar signs; Markdown would otherwise read `\(` as an escaped
 *   parenthesis and lose the backslash).
 * - `$$…$$` that fills its own line(s) becomes a display block.
 * - A single `$` opens inline math only when it can be read as math in one
 *   way (the Pandoc rule, a little stricter): the opening `$` is followed by
 *   a non-space and is not glued to a word before it, the closing `$` is the
 *   next one on the same line, is preceded by a non-space and is not
 *   followed by a letter or digit. Every other dollar sign is escaped, so
 *   "costs $5 and $10" stays prose.
 * - Code (fenced blocks and inline code spans) is never touched.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Splits text into code fences and the rest; only the rest is rewritten. */
export function prepareMath(markdown: string): string {
  if (!markdown.includes('$') && !markdown.includes('\\(') && !markdown.includes('\\[')) return markdown;
  const lines = markdown.split('\n');
  const out: string[] = [];
  let prose: string[] = [];
  let fence: string | undefined;
  const flush = () => {
    if (prose.length) out.push(rewriteProse(prose.join('\n')));
    prose = [];
  };
  for (const line of lines) {
    const match = FENCE.exec(line);
    if (fence) {
      out.push(line);
      if (match && match[1]![0] === fence[0] && match[1]!.length >= fence.length && line.trim() === match[1]) fence = undefined;
      continue;
    }
    if (match) {
      flush();
      fence = match[1]!;
      out.push(line);
      continue;
    }
    prose.push(line);
  }
  flush();
  return out.join('\n');
}

/** Rewrites prose outside inline code spans. */
function rewriteProse(text: string): string {
  let result = '';
  let plainStart = 0;
  let i = 0;
  const segments: Array<{ code: boolean; text: string }> = [];
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] !== '`') {
      i += 1;
      continue;
    }
    let run = 1;
    while (text[i + run] === '`') run += 1;
    const marker = '`'.repeat(run);
    // The closing run must have exactly the same length.
    let close = text.indexOf(marker, i + run);
    while (close >= 0 && (text[close + run] === '`' || text[close - 1] === '`')) close = text.indexOf(marker, close + 1);
    if (close < 0) {
      i += run;
      continue;
    }
    segments.push({ code: false, text: text.slice(plainStart, i) });
    segments.push({ code: true, text: text.slice(i, close + run) });
    i = close + run;
    plainStart = i;
  }
  segments.push({ code: false, text: text.slice(plainStart) });
  for (const segment of segments) result += segment.code ? segment.text : rewriteMath(segment.text);
  return result;
}

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Whether position `at` is preceded on its line only by whitespace. */
function startsLine(text: string, at: number): boolean {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  return text.slice(lineStart, at).trim() === '';
}
/** Whether position `at` is followed on its line only by whitespace. */
function endsLine(text: string, at: number): boolean {
  const lineEnd = text.indexOf('\n', at);
  return text.slice(at, lineEnd < 0 ? undefined : lineEnd).trim() === '';
}
/** The next occurrence of `needle` that is not escaped and not after a blank line. */
function findClose(text: string, needle: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '\\' && needle[0] !== '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '\n' && /^\n[ \t]*\n/.test(text.slice(i, i + 40))) return -1; // a blank line ends the paragraph
    if (text.startsWith(needle, i)) {
      if (needle[0] === '\\' && text[i - 1] === '\\') continue;
      return i;
    }
  }
  return -1;
}

function display(text: string, open: number, close: number, closeLength: number, body: string): { out: string; block: boolean } {
  const block = startsLine(text, open) && endsLine(text, close + closeLength);
  const clean = body.trim();
  if (block) return { out: `$$\n${clean}\n$$`, block };
  return { out: `$$${clean}$$`, block };
}

function rewriteMath(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\\') {
      const next = text[i + 1];
      if (next === '(' || next === '[') {
        const closer = next === '(' ? '\\)' : '\\]';
        const close = findClose(text, closer, i + 2);
        const body = close >= 0 ? text.slice(i + 2, close) : '';
        if (close >= 0 && body.trim() && !body.includes('$')) {
          if (next === '[') {
            const { out: rendered, block } = display(text, i, close, 2, body);
            out += rendered;
            i = close + 2;
            // A display block owns its line: drop trailing spaces before the newline.
            if (block) while (text[i] === ' ' || text[i] === '\t') i += 1;
          } else {
            out += `$${body.trim()}$`;
            i = close + 2;
          }
          continue;
        }
      }
      // Any other escape is kept exactly as written.
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c !== '$') {
      out += c;
      i += 1;
      continue;
    }
    if (text[i + 1] === '$') {
      const close = findClose(text, '$$', i + 2);
      const body = close >= 0 ? text.slice(i + 2, close) : '';
      if (close >= 0 && body.trim()) {
        out += display(text, i, close, 2, body).out;
        i = close + 2;
        continue;
      }
      out += '\\$\\$';
      i += 2;
      continue;
    }
    // A single dollar sign.
    const opens = !isSpace(text[i + 1]) && !isWord(text[i - 1]);
    if (opens) {
      const lineEnd = text.indexOf('\n', i);
      const end = lineEnd < 0 ? text.length : lineEnd;
      let close = -1;
      for (let j = i + 1; j < end; j += 1) {
        if (text[j] === '\\') {
          j += 1;
          continue;
        }
        if (text[j] === '$') {
          close = j;
          break;
        }
      }
      if (close > i + 1 && !isSpace(text[close - 1]) && text[close + 1] !== '$' && !isWord(text[close + 1])) {
        out += text.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    out += '\\$';
    i += 1;
  }
  return out;
}

/**
 * KaTeX settings for untrusted text. `trust: false` refuses \href, \url,
 * \includegraphics and the \html… commands; sizes and macro expansion are
 * bounded so a reply cannot make the page huge or slow; a formula KaTeX
 * cannot read is shown as its source text instead of throwing.
 */
export const KATEX_OPTIONS = {
  trust: false,
  strict: 'warn',
  throwOnError: false,
  maxSize: 20,
  maxExpand: 300,
  output: 'htmlAndMathml',
  errorColor: 'var(--color-danger, #b42318)',
} as const;
