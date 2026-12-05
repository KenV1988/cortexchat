/**
 * The Markdown pipeline shared by the chat view and its tests: GitHub
 * Markdown, math (remark-math + KaTeX with untrusted-input settings), code
 * highlighting and citation chips.
 */
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { KATEX_OPTIONS } from './mathText';

export interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

export function textOf(node: HastNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

const MARKER = /\[S(\d{1,3})\]/g;

const isMath = (node: HastNode) => {
  const classes = node.properties?.className;
  return Array.isArray(classes) && classes.some((c) => typeof c === 'string' && c.startsWith('katex'));
};

/**
 * Turns citation markers ([S1]) in prose into <cite data-n> elements so they
 * can be drawn as chips. Code and math are left alone. The markers were
 * already validated by the application before the reply was stored.
 */
export function rehypeCitations() {
  const walk = (node: HastNode) => {
    if (!node.children || node.tagName === 'code' || node.tagName === 'pre' || isMath(node)) return;
    const next: HastNode[] = [];
    for (const child of node.children) {
      if (child.type !== 'text' || !child.value || !child.value.includes('[S')) {
        walk(child);
        next.push(child);
        continue;
      }
      let last = 0;
      for (const match of child.value.matchAll(MARKER)) {
        const at = match.index ?? 0;
        if (at > last) next.push({ type: 'text', value: child.value.slice(last, at) });
        next.push({ type: 'element', tagName: 'cite', properties: { dataN: match[1] }, children: [{ type: 'text', value: `S${match[1]}` }] });
        last = at + match[0].length;
      }
      if (last < child.value.length) next.push({ type: 'text', value: child.value.slice(last) });
    }
    node.children = next;
  };
  return (tree: HastNode) => walk(tree);
}

export const REMARK_PLUGINS = [remarkGfm, [remarkMath, { singleDollarTextMath: true }]] as never;
// KaTeX runs before highlighting so a ```math block is typeset, not coloured as code.
export const REHYPE_PLUGINS = [[rehypeKatex, KATEX_OPTIONS], rehypeHighlight, rehypeCitations] as never;
