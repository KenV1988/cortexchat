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
- The interface language is chosen in Settings → General or in the first-run screen.
  The desktop app passes the same choice to its menus, tray and dialogs
  (`apps/desktop/lib/i18n.js`) and to the installer (English or Estonian).

## Reply language (what the assistant answers in)

Separate from the interface language. Decided by the application, not left
to the model: `resolveReplyLanguage` (`packages/core/src/replyLanguage.ts`,
pure, no model call) runs for every chat turn in `chatTurn.ts`, and the
result is given to the model as an explicit rule ("Reply language:
Estonian …") in the system text. Order:

1. an explicit request in the latest message ("answer in English",
   "vasta eesti keeles", "palun eesti keeles");
2. an earlier explicit request in the same conversation (it holds until
   another one);
3. Settings → General → **Reply language** when it is Estonian or English
   (stored with the other settings; default **Automatic**);
4. Automatic: the latest message's language when it is clear — a greeting
   ("tere", "hommikust", "hi") or at least three recognised words;
5. otherwise the language the conversation already has, so "ok", "jah",
   "thanks", a command or a code block does not switch it;
6. otherwise the interface language.

Code, inline code, web addresses, paths, identifiers and quotations are
ignored when the language is detected. A translation request ("tõlgi
inglise keelde: …", "translate into Estonian: …") keeps the reply in the
request's language and tells the model to write the translation itself in
the target language.

After the reply, `checkReplyLanguage` looks for an obvious wrong-language
reply — at least 12 words of prose with no Estonian word or letter when
Estonian was asked for, or almost no English words when English was — and
the same model is asked once to write it again (streamed as a revision).
One rewrite at most; if it does not help, the first reply is kept with a
note. Short replies, code, quotations and translations are never judged.
The detector knows Estonian and English only: it does not identify other
languages, it only sees that a reply has no Estonian (or no English) in it.

Detection is word-list based and bounded; it is not a general language
identifier. What a small local model writes in Estonian can still contain
grammar mistakes — the application controls the language, not the quality.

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
