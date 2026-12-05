'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Copies text to the clipboard. Uses the asynchronous Clipboard API when the
 * page may (secure context, permission granted) and falls back to the older
 * `execCommand('copy')` on a hidden text field when that API is missing or
 * refused — for example on a plain-HTTP address reached from another device.
 * Resolves to how the text was copied, or `false` when neither way worked.
 */
export async function copyText(text: string, env: { navigator?: Navigator; document?: Document } = {}): Promise<'clipboard' | 'fallback' | false> {
  const nav = env.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  const doc = env.document ?? (typeof document !== 'undefined' ? document : undefined);
  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return 'clipboard';
    } catch {
      /* refused or unavailable: try the fallback */
    }
  }
  return doc && fallbackCopy(text, doc) ? 'fallback' : false;
}

function fallbackCopy(text: string, doc: Document): boolean {
  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  // Off screen but still selectable; fixed so the page does not scroll.
  area.style.cssText = 'position:fixed;top:0;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;';
  const active = doc.activeElement as HTMLElement | null;
  const selection = doc.getSelection?.();
  const saved = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
  doc.body.appendChild(area);
  let ok = false;
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    ok = doc.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    area.remove();
    if (saved && selection) {
      selection.removeAllRanges();
      selection.addRange(saved);
    }
    active?.focus?.({ preventScroll: true });
  }
  return ok;
}

/** A copy action with a short-lived confirmation: `state` is 'copied' or 'failed' for 1.5 s after a click. */
export function useCopy(): { state: 'idle' | 'copied' | 'failed'; copy: (text: string) => void } {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback((text: string) => {
    void copyText(text).then((how) => {
      setState(how ? 'copied' : 'failed');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), how ? 1500 : 3000);
    });
  }, []);
  return { state, copy };
}
