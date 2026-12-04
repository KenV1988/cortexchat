import { DEFAULT_LANG, translate, type Dict, type KeyOf, type Lang, type Params } from './core';
import { en } from './messages/en';
import { et } from './messages/et';

export * from './core';

export const DICTS: Record<Lang, Dict> = { en, et };

/** Every message key. `t('nav.newChat')` is checked at compile time. */
export type MessageKey = KeyOf<typeof en>;
export type Translate = (key: MessageKey, params?: Params) => string;

export function createTranslator(lang: Lang = DEFAULT_LANG): Translate {
  return (key, params) => translate(DICTS, lang, key, params);
}
