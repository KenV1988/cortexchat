# Localization

CortexChat ships in English and Estonian. Both are complete; neither is a
fallback for the other.

## How it works

- Messages live in `apps/web/lib/i18n/messages/<lang>/<namespace>.ts`
  (namespaces: common, nav, shell, chat, composer, conversations, search,
  memory, projects, agents, permissions, research, documents, knowledge,
  artifacts, analysis, models, settings, backup, onboarding, login, errors,
  shortcuts).
- The English files define the shape; the Estonian files are typed against
  it (`Shape<T>`), so a missing or extra key is a TypeScript error.
- `lib/i18n/core.ts`: plural forms through `Intl.PluralRules`, `{name}`
  placeholders, number/date/size formatters (`en-GB`, `et-EE`), relative
  date groups.
- Server: `getServerLang()` reads the `cortexchat-lang` cookie, then the
  browser's `Accept-Language`. Client: `I18nProvider`, `useI18n()`, `useT()`.
- The language is chosen in Settings → Appearance or in the first-run screen.
  The desktop app passes the same choice to its menus, tray and dialogs
  (`apps/desktop/lib/i18n.js`) and to the installer (English or Estonian).

## Checks

`apps/web/lib/i18n/__tests__/i18n.test.ts` fails when:

- the two languages do not have the same keys;
- a message is empty, or the placeholders differ between languages;
- any literal `t('namespace.key')` in `app/`, `components/`, `lib/` does not exist.

Run it with `pnpm --filter @cortexchat/web test -- i18n`.

## What is not translated

- Text that comes from the model, from documents, or from web pages.
- Model names, file names and technical identifiers.
- Server log lines and diagnostics reports (English, by design: they are for
  troubleshooting and contain no user text).
- Error text returned by the server is mapped to a translated sentence by
  status code and error code where one exists; otherwise a translated generic
  sentence is shown with the server text as detail.

## Adding a string

1. Add the key to the English namespace file.
2. Add the Estonian text to the matching `et` file (TypeScript will insist).
3. Use `t('namespace.key', { …values })` in the component.
4. Run the i18n test.
