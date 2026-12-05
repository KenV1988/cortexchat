# Accessibility

Target: WCAG 2.2 level AA. **CortexChat does not claim conformance.** No
audit by an accessibility specialist, no screen-reader session and no
automated scan (axe or similar) has been run. This page lists what was built
for it and what is open.

## Built in

- **Keyboard:** every action is reachable by keyboard; a "Skip to content"
  link is the first stop on every page; shortcuts are listed in the app
  (Ctrl+/) and in `apps/web/lib/client/shortcuts.ts`. Dialogs, menus, tabs,
  popovers and switches are Radix primitives (focus trapping, Escape, arrow keys).
- **Focus:** a 2 px focus ring in the `focus` colour on every interactive
  element (`:focus-visible`), kept under Windows high contrast.
- **Names:** icon-only buttons carry a label (also shown as a tooltip);
  form fields have labels.
- **Live regions:** reply progress, copy confirmations, search counts and
  toasts are announced through `aria-live` (8 components).
- **Colour:** a higher-contrast mode (Settings → Appearance) for light and
  dark; Windows contrast themes (`forced-colors`) hand colours to the system;
  local and cloud replies are told apart by text and icon, not by colour alone.
- **Motion:** animations stop under `prefers-reduced-motion`.
- **Reflow:** checked at 390 px wide with no horizontal scrolling (see
  `PHASE6-VERIFICATION.md`).
- **Language:** `<html lang>` follows the chosen language (en / et).

## Open

- Screen readers (NVDA, Narrator) have not been tried.
- No automated scan has been run; contrast values were chosen by hand, not
  measured page by page.
- The Memory, Projects, Agents and Research pages were rebuilt on the design
  system (labels with icon and text, real `<label>`s, confirmation dialogs,
  visible focus) and checked for overflow at 1440x900 and 390x844 only.
- Conversations over 40 messages are windowed: only messages near the
  screen are in the page, so a screen reader's browse mode and the
  browser's Ctrl+F see only those. Ctrl+Shift+F searches every message.
- Formulas are rendered with KaTeX with MathML kept for screen readers; not
  tried with a screen reader.
