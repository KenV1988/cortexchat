import 'server-only';
import { cookies, headers } from 'next/headers';
import { createTranslator, isLang, LANG_COOKIE, pickLang, type Lang, type Translate } from './index';

/** The language for this request: the saved choice, else the browser's preference. */
export async function getServerLang(): Promise<Lang> {
  const saved = (await cookies()).get(LANG_COOKIE)?.value;
  if (isLang(saved)) return saved;
  return pickLang((await headers()).get('accept-language'));
}

export async function getServerT(): Promise<{ t: Translate; lang: Lang }> {
  const lang = await getServerLang();
  return { t: createTranslator(lang), lang };
}
