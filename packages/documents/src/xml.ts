import { XMLParser } from 'fast-xml-parser';
import { DocumentError } from './limits.js';

/**
 * XML is parsed with entity processing off. A DOCTYPE with an internal
 * subset or any ENTITY declaration is refused outright: no legitimate
 * Office or OpenDocument part needs one, and they are how entity-expansion
 * ("billion laughs") and external-entity attacks are written. Nothing is
 * ever fetched from a SYSTEM or PUBLIC identifier.
 */
export function assertNoEntities(xml: string): void {
  // Only the prolog can declare entities; looking at the first part is enough and keeps this O(1) for large parts.
  const head = xml.slice(0, 20_000);
  if (/<!ENTITY/i.test(head) || /<!DOCTYPE[^>]*\[/i.test(head)) throw new DocumentError('the file declares XML entities, which is not allowed', 'xml_entities');
}

/** An element in document order: tag name, attributes, children (elements and text). */
export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

const ordered = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  processEntities: false,
  htmlEntities: false,
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  allowBooleanAttributes: true,
});

const PREDEFINED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** Decodes the five predefined entities and numeric character references — and nothing else. */
export function decodeXmlText(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code > 0x10ffff || code === 0) return '';
      try {
        return String.fromCodePoint(code);
      } catch {
        return '';
      }
    }
    return PREDEFINED[body] ?? whole;
  });
}

type Raw = Record<string, unknown>;

function convert(raw: Raw[], depth: number, maxDepth: number): Array<XmlNode | string> {
  if (depth > maxDepth) throw new DocumentError('the file is nested more deeply than allowed', 'too_deep');
  const out: Array<XmlNode | string> = [];
  for (const item of raw) {
    if ('#text' in item) {
      out.push(decodeXmlText(String(item['#text'])));
      continue;
    }
    const tag = Object.keys(item).find((k) => k !== ':@');
    if (!tag || tag.startsWith('?')) continue;
    const attrsRaw = (item[':@'] ?? {}) as Record<string, unknown>;
    const attrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrsRaw)) attrs[k] = decodeXmlText(String(v));
    const value = item[tag];
    out.push({ tag, attrs, children: Array.isArray(value) ? convert(value as Raw[], depth + 1, maxDepth) : [] });
  }
  return out;
}

export function parseXml(xml: string, maxDepth = 256): XmlNode[] {
  assertNoEntities(xml);
  let raw: Raw[];
  try {
    raw = ordered.parse(xml) as Raw[];
  } catch {
    throw new DocumentError('the file contains XML that cannot be read', 'malformed');
  }
  return convert(raw, 0, maxDepth).filter((n): n is XmlNode => typeof n !== 'string');
}

export function isNode(value: XmlNode | string): value is XmlNode {
  return typeof value !== 'string';
}

/** First descendant with the tag (depth-first), or undefined. */
export function find(node: XmlNode | XmlNode[], tag: string): XmlNode | undefined {
  const list = Array.isArray(node) ? node : [node];
  for (const n of list) {
    if (n.tag === tag) return n;
    const inner = find(n.children.filter(isNode), tag);
    if (inner) return inner;
  }
  return undefined;
}

/** All descendants with the tag, in document order. Does not descend into matches. */
export function findAll(node: XmlNode | XmlNode[], tag: string, out: XmlNode[] = []): XmlNode[] {
  const list = Array.isArray(node) ? node : [node];
  for (const n of list) {
    if (n.tag === tag) out.push(n);
    else findAll(n.children.filter(isNode), tag, out);
  }
  return out;
}

export function childrenOf(node: XmlNode, tag?: string): XmlNode[] {
  const all = node.children.filter(isNode);
  return tag ? all.filter((c) => c.tag === tag) : all;
}

/** Concatenated text of a node and its descendants. */
export function textOf(node: XmlNode | string): string {
  if (typeof node === 'string') return node;
  let out = '';
  for (const child of node.children) out += textOf(child);
  return out;
}
