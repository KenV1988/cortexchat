const test = require('node:test');
const assert = require('node:assert/strict');
const { StartupGate, windowBackground, startingPage } = require('../lib/startup');
const { translator } = require('../lib/i18n');

test('startup: a request to show the app while it starts opens no window (regression: black second window)', () => {
  const gate = new StartupGate();
  assert.equal(gate.request(), 'wait');
  assert.equal(gate.request(), 'wait');
  // The real window opens once and learns that someone asked for it.
  assert.equal(gate.open(), true);
  assert.equal(gate.request(), 'show');
  assert.equal(gate.open(), false);
});

test('startup: without an early request the window opens normally', () => {
  const gate = new StartupGate();
  assert.equal(gate.open(), false);
  assert.equal(gate.request(), 'show');
});

test('startup: window background follows the system theme, so a light theme does not flash black', () => {
  assert.equal(windowBackground(true), '#111315');
  assert.equal(windowBackground(false), '#f6f7f9');
});

test('startup: the starting page is static, escaped and in the chosen language', () => {
  for (const lang of ['en', 'et']) {
    const t = translator(lang);
    const html = startingPage({ lang, title: t('starting.title'), body: t('starting.body'), dark: lang === 'et' });
    assert.match(html, new RegExp(`<html lang="${lang}">`));
    assert.ok(html.includes(t('starting.title')));
    assert.ok(!/<script/i.test(html), 'no script');
    assert.match(html, /default-src 'none'/);
  }
  const hostile = startingPage({ lang: 'xx', title: '<img src=x onerror=1>', body: '"&', dark: false });
  assert.ok(!hostile.includes('<img'));
  assert.match(hostile, /<html lang="en">/);
});
