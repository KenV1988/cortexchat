import { describe, expect, it, vi } from 'vitest';
import { copyText } from '../clipboard';
import { findMatches, findableText } from '../conversationFind';

/** A minimal document: enough for the hidden-textarea fallback. */
function fakeDocument(execResult: boolean | 'throw') {
  const appended: Array<{ value: string; removed: boolean }> = [];
  const doc = {
    activeElement: { focus: vi.fn() },
    getSelection: () => ({ rangeCount: 0, getRangeAt: vi.fn(), removeAllRanges: vi.fn(), addRange: vi.fn() }),
    createElement: () => {
      const area = { value: '', style: { cssText: '' }, tabIndex: 0, removed: false, setAttribute: vi.fn(), select: vi.fn(), setSelectionRange: vi.fn(), remove() { area.removed = true; } };
      return area;
    },
    body: { appendChild: (el: { value: string; removed: boolean }) => appended.push(el) },
    execCommand: vi.fn(() => {
      if (execResult === 'throw') throw new Error('not allowed');
      return execResult;
    }),
  };
  return { doc: doc as unknown as Document, appended, exec: doc.execCommand };
}

describe('copyText', () => {
  it('uses the Clipboard API when it is allowed', async () => {
    const writeText = vi.fn(async () => undefined);
    const { doc, exec } = fakeDocument(true);
    expect(await copyText('# Title\n\n$x^2$', { navigator: { clipboard: { writeText } } as unknown as Navigator, document: doc })).toBe('clipboard');
    expect(writeText).toHaveBeenCalledWith('# Title\n\n$x^2$');
    expect(exec).not.toHaveBeenCalled();
  });

  it('falls back to a hidden text field when the Clipboard API is refused', async () => {
    const writeText = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    const { doc, appended, exec } = fakeDocument(true);
    expect(await copyText('raw **markdown**', { navigator: { clipboard: { writeText } } as unknown as Navigator, document: doc })).toBe('fallback');
    expect(exec).toHaveBeenCalledWith('copy');
    expect(appended[0]!.value).toBe('raw **markdown**');
    expect(appended[0]!.removed).toBe(true); // nothing is left in the page
  });

  it('falls back when there is no Clipboard API at all (plain HTTP from another device)', async () => {
    const { doc } = fakeDocument(true);
    expect(await copyText('x', { navigator: {} as Navigator, document: doc })).toBe('fallback');
  });

  it('reports failure when neither way works, so the button can say so', async () => {
    expect(await copyText('x', { navigator: {} as Navigator, document: fakeDocument(false).doc })).toBe(false);
    expect(await copyText('x', { navigator: {} as Navigator, document: fakeDocument('throw').doc })).toBe(false);
  });
});

describe('find in conversation (data, not the page)', () => {
  const messages = [
    { role: 'user', content: 'What is the forklift speed limit?' },
    { role: 'assistant', content: 'The **forklift** limit is 6 km/h. See [the handbook](https://example.com/forklift.pdf) [S1].\n\n```ts\nconst forklift = 1;\n```' },
    ...Array.from({ length: 1998 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `filler ${i}` })),
    { role: 'user', content: 'Forklift again, at the very end' },
  ];

  it('finds text in every message, including ones far outside the rendered window', () => {
    const found = findMatches(messages, 'forklift');
    expect(found.map((m) => m.index)).toEqual([0, 1, 1, 2000]);
    expect(found.map((m) => m.nth)).toEqual([0, 0, 1, 0]);
  });

  it('counts what a reader sees: link addresses and Markdown marks are not matches', () => {
    expect(findableText('The **forklift** [the handbook](https://example.com/forklift.pdf) [S1]')).toBe('The forklift the handbook S1');
    expect(findMatches(messages, 'example.com')).toEqual([]);
    expect(findMatches(messages, 's1').map((m) => m.index)).toEqual([1]);
  });

  it('is case-insensitive, needs two characters and is bounded', () => {
    expect(findMatches(messages, 'FORKLIFT')).toHaveLength(4);
    expect(findMatches(messages, 'f')).toEqual([]);
    expect(findMatches(messages, 'filler', 50)).toHaveLength(50);
  });

  it('Estonian text is found the same way', () => {
    expect(findMatches([{ role: 'user', content: 'Tõstuki kiiruspiirang' }, { role: 'assistant', content: '**Tõstuki** kiirus on 6 km/h.' }], 'tõstuki')).toHaveLength(2);
  });
});
