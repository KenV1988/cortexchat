// What the desktop shell shows while the local service is starting.
//
// The main window can load the application only once the backend answers.
// Before that, a second start of the app (or the dock/tray) must not create
// a window: it would load an address nothing answers yet, stay black and
// never recover, and the real window would open beside it. The request is
// remembered instead, and a small starting window shows that the app is
// coming.

/** Decides what a request to show the window does before and after start-up. */
class StartupGate {
  constructor() {
    this.ready = false;
    this.wanted = false;
  }

  /** 'show' once the application is loaded; before that 'wait' (remembered). */
  request() {
    if (this.ready) return 'show';
    this.wanted = true;
    return 'wait';
  }

  /** The main window exists. Returns whether someone asked to see it while it was starting. */
  open() {
    this.ready = true;
    const wanted = this.wanted;
    this.wanted = false;
    return wanted;
  }
}

/** Background of a window before its page paints: the theme the page will most likely use. */
function windowBackground(dark) {
  return dark ? '#111315' : '#f6f7f9';
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * The starting window's page: static text, no script, nothing loaded from
 * anywhere (the content security policy allows inline style only).
 */
function startingPage({ lang, title, body, dark }) {
  const bg = windowBackground(dark);
  const fg = dark ? '#e7e9ec' : '#1b1d21';
  const muted = dark ? '#9aa0a8' : '#5b616b';
  const accent = dark ? '#4ade80' : '#15803d';
  return `<!DOCTYPE html>
<html lang="${lang === 'et' ? 'et' : 'en'}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(title)}</title>
<style>
html,body{margin:0;height:100%;background:${bg};color:${fg};font:14px/1.45 "Segoe UI",system-ui,sans-serif;-webkit-user-select:none;user-select:none;cursor:default}
main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:0 28px;text-align:center;box-sizing:border-box}
h1{margin:0;font-size:17px;font-weight:600}
p{margin:0;color:${muted};font-size:13px}
.bar{width:160px;height:3px;border-radius:2px;background:${muted}33;overflow:hidden;margin-top:6px}
.bar i{display:block;width:40%;height:100%;background:${accent};border-radius:2px;animation:move 1.4s ease-in-out infinite}
@keyframes move{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}
@media (prefers-reduced-motion:reduce){.bar i{animation:none;width:100%;opacity:.5}}
</style>
</head>
<body><main role="status" aria-live="polite"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p><div class="bar" aria-hidden="true"><i></i></div></main></body>
</html>`;
}

module.exports = { StartupGate, windowBackground, startingPage, escapeHtml };
