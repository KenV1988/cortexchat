/** Theme preference: what the user chose, kept in this browser. */
export type ThemeChoice = 'light' | 'dark' | 'system';
export const THEME_KEY = 'cortexchat-theme';
export const CONTRAST_KEY = 'cortexchat-contrast';

export function readTheme(): ThemeChoice {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function readContrast(): boolean {
  try {
    return localStorage.getItem(CONTRAST_KEY) === 'more';
  } catch {
    return false;
  }
}

export function applyTheme(choice: ThemeChoice, moreContrast: boolean): void {
  const root = document.documentElement;
  const dark = choice === 'dark' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.toggle('dark', dark);
  const osContrast = window.matchMedia('(prefers-contrast: more)').matches;
  if (moreContrast || osContrast) root.dataset.contrast = 'more';
  else delete root.dataset.contrast;
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    /* private browsing: the choice lasts for this page only */
  }
}

export function saveContrast(more: boolean): void {
  try {
    if (more) localStorage.setItem(CONTRAST_KEY, 'more');
    else localStorage.removeItem(CONTRAST_KEY);
  } catch {
    /* as above */
  }
}

/** Runs before the first paint so the page never flashes the wrong theme. Kept in step with applyTheme. */
export const THEME_INIT_SCRIPT = `
try {
  var t = localStorage.getItem('${THEME_KEY}');
  var d = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  if (d) document.documentElement.classList.add('dark');
  if (localStorage.getItem('${CONTRAST_KEY}') === 'more' || matchMedia('(prefers-contrast: more)').matches) document.documentElement.dataset.contrast = 'more';
} catch (e) {}
`;
