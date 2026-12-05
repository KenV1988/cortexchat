# Design system

The interface is built from one set of design tokens and a small set of
components. Everything visible in the app should come from these; a page that
needs something new adds it here first.

## Tokens

Defined in `apps/web/app/globals.css` as CSS custom properties and exposed to
Tailwind 4 through `@theme inline`, so a token is used as an ordinary utility
(`bg-surface`, `text-fg-muted`, `border-line`, `h-control`, `w-sidebar`).

| Group | Tokens | Notes |
|---|---|---|
| Surfaces | `canvas`, `surface`, `surface-2`, `surface-3`, `overlay`, `code` | Graphite neutrals; `surface-*` step up for raised areas |
| Text | `fg`, `fg-muted`, `fg-subtle`, `fg-on-accent` | `fg-subtle` is for non-essential text only (contrast is lower) |
| Lines | `line`, `line-strong` | |
| Accent | `accent`, `accent-hover`, `accent-soft`, `accent-fg`, `focus` | Ink blue; `focus` draws every focus ring |
| Status | `success`, `warning`, `danger`, `info` (each with `-soft`) | |
| Where it ran | `local`, `cloud` (each with `-soft`) | Every reply is marked with one of these; cloud is never shown in the local colour |
| Size | `control-sm`, `control`, `control-lg`, `topbar`, `sidebar`, `panel`, `rail`, `reading` | Heights of controls and widths of the shell areas |
| Type | `text-2xs` … `text-xl` with line heights | Sans and mono stacks use system fonts; nothing is downloaded |
| Shape and depth | `radius-xs` … `radius-xl`, `shadow-raised`, `shadow-pop`, `shadow-modal` | |
| Motion | `dur-fast`, `dur`, `ease-standard` | Turned off under `prefers-reduced-motion` |

## Themes

- **Light / dark / system** — the `dark` class on `<html>`; *system* follows
  `prefers-color-scheme`. Stored per browser (`lib/client/theme.ts`) and set
  before first paint, so the page does not flash.
- **Higher contrast** — `data-contrast="more"` raises text and line
  contrast in both themes (Settings → Appearance).
- **Windows high contrast** — under `forced-colors: active` the app hands
  colours to the system palette and keeps focus rings and borders visible.

## Components

`apps/web/components/ui` (import from `components/ui`):

- `Button`, `IconButton` (an icon button always has an accessible name and a tooltip)
- `Badge`, `Notice`, `EmptyState`, `Skeleton`, `Spinner`, `Kbd`, `ErrorNotice`
- `Field`, `Input`, `Textarea`, `Select`, `Checkbox`, `Switch`
- `Page`, `PageHeader`, `Card`, `Section`, `Rows`
- `Dialog`, `ConfirmDialog` (destructive confirmations), `Menu*`, `Tabs`, `Segmented`, `Tooltip`, `Popover`
- `ToastProvider` / `useToast`

Dialogs, menus, tabs, tooltips, popovers and switches are Radix primitives,
which supply keyboard handling and focus management. Icons are `lucide-react`.

## Shell

`components/shell`: `AppShell` (sidebar, top bar, optional context panel,
status bar), `Sidebar`, `StatusBar`, `ContextPanel`, `ShortcutsDialog`,
`Preferences` (theme, contrast, language). Shortcuts are listed in
`lib/client/shortcuts.ts` and in the app (Ctrl+/).

## Rules

- No raw colours in components; use a token. A new colour is a new token with
  a light, dark and higher-contrast value.
- Every user-visible string goes through the translator (`docs/LOCALIZATION.md`).
- Show only real state: no invented progress, no control that does nothing.
- Errors are shown with `ErrorNotice` / `describeError` (`lib/client/errors.ts`),
  which maps status codes and error codes to plain sentences in both languages.
