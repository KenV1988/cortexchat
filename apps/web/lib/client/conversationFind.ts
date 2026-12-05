/**
 * Find in conversation. A long conversation is windowed — only messages near
 * the viewport exist in the page — so matches are counted in the messages
 * themselves (the data), and only the current match is located in the page
 * after its message has been scrolled into the window.
 */

export interface FindMatch {
  /** Position of the message in the conversation. */
  index: number;
  /** Which occurrence inside that message (0-based). */
  nth: number;
}

export const FIND_LIMIT = 2000;

/**
 * Text of a message as a reader sees it, near enough for counting: link
 * addresses, emphasis marks, heading marks and code fences are dropped.
 * TeX source is kept (the page keeps it as the formula's text alternative).
 */
export function findableText(content: string): string {
  return content
    .replace(/^\s{0,3}(`{3,}|~{3,}).*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[S(\d{1,3})\]/g, 'S$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/`+/g, '');
}

/** Every occurrence of `query` (case-insensitive, at least two characters) in the messages, in order, up to `limit`. */
export function findMatches(messages: ReadonlyArray<{ content: string; role?: string }>, query: string, limit = FIND_LIMIT): FindMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2) return [];
  const out: FindMatch[] = [];
  messages.forEach((message, index) => {
    if (out.length >= limit) return;
    const hay = (message.role === 'user' ? message.content : findableText(message.content)).toLowerCase();
    let nth = 0;
    for (let at = hay.indexOf(needle); at >= 0 && out.length < limit; at = hay.indexOf(needle, at + needle.length)) out.push({ index, nth: nth++ });
  });
  return out;
}

/**
 * Ranges of `query` inside the readable text of one rendered message: only
 * inside `[data-find-scope]`, never in buttons and labels (`[data-find-skip]`)
 * nor in the visual copy of a formula (its text alternative is searched).
 */
export function rangesIn(root: Element, query: string): Range[] {
  const needle = query.trim().toLowerCase();
  const ranges: Range[] = [];
  if (needle.length < 2) return ranges;
  const doc = root.ownerDocument;
  for (const scope of Array.from(root.querySelectorAll('[data-find-scope]'))) {
    const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('[data-find-skip], .katex-html')) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.katex-mathml') && !parent.closest('annotation')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.nodeValue ?? '').toLowerCase();
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
        const range = doc.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        ranges.push(range);
      }
    }
  }
  return ranges;
}
