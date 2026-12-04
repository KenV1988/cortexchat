import { describe, expect, it } from 'vitest';
import { matchShortcut, SHORTCUTS, shortcutKeys } from '../shortcuts';

const ev = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

describe('keyboard shortcuts', () => {
  it('matches exactly the declared modifiers', () => {
    expect(matchShortcut(ev('k', { ctrlKey: true }), false)?.id).toBe('search');
    expect(matchShortcut(ev('K', { ctrlKey: true, shiftKey: true }), false)).toBeUndefined();
    expect(matchShortcut(ev('k'), false)).toBeUndefined();
    expect(matchShortcut(ev('k', { metaKey: true }), true)?.id).toBe('search');
    expect(matchShortcut(ev('k', { ctrlKey: true }), true)).toBeUndefined();
    expect(matchShortcut(ev('O', { ctrlKey: true, shiftKey: true }), false)?.id).toBe('newChat');
  });

  it('does not take over standard Windows or browser shortcuts', () => {
    const reserved = ['n', 't', 'w', 'f', 'p', 's', 'r', 'l', 'c', 'v', 'x', 'z', 'y', 'a', 'h', 'j', 'd'];
    for (const key of reserved) expect(matchShortcut(ev(key, { ctrlKey: true }), false), `Ctrl+${key}`).toBeUndefined();
    expect(matchShortcut(ev('F4', { altKey: true }), false)).toBeUndefined();
    expect(matchShortcut(ev('Tab', { altKey: true }), false)).toBeUndefined();
  });

  it('has no two shortcuts on the same keys', () => {
    const seen = new Set(SHORTCUTS.map((s) => shortcutKeys(s, false).join('+')));
    expect(seen.size).toBe(SHORTCUTS.length);
  });
});
