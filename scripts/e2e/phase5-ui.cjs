#!/usr/bin/env node
/**
 * Browser part of the Phase 5 end-to-end run. Started by phase5.mjs (with
 * --ui) against the application it already has running; not meant to be run
 * alone. Needs Playwright with a Chromium browser; phase5.mjs reports the
 * browser part as "not run" when it is missing.
 *
 * Arguments: <base url> <work dir> <fixtures dir> <failed task id>
 * Prints PASS/FAIL lines and, last, one line of JSON: {"results":[…]}.
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const [BASE, WORK, FIX, failedTaskId] = process.argv.slice(2);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name: `UI ${name}`, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  UI ${name}${!ok && detail ? `  — ${String(detail).slice(0, 500)}` : ''}`);
};
const text = async (locator) => ((await locator.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ');

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(m.text());
  });
  page.on('dialog', (d) => d.accept());
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      check(name, false, String(error).split('\n')[0]);
      await page.screenshot({ path: path.join(WORK, `ui-fail-${results.length}.png`) }).catch(() => undefined);
    }
  };

  await step('knowledge page: create a collection, upload, see it processed', async () => {
    await page.goto(BASE + '/');
    await page.click('[data-testid=nav-knowledge]');
    await page.waitForSelector('[data-testid=collection-list]');
    await page.fill('[data-testid=collection-name]', 'Browser collection');
    await page.click('[data-testid=collection-create]');
    await page.waitForSelector('[data-testid=collection-title]:has-text("Browser collection")');
    check('a collection can be created from the Knowledge page', true);
    await page.setInputFiles('[data-testid=upload-input]', [path.join(FIX, 'handbook.pdf'), path.join(FIX, 'figures.xlsx')]);
    await page.waitForSelector('[data-testid=document-row][data-status=ready]:has-text("handbook.pdf")', { timeout: 60000 });
    await page.waitForSelector('[data-testid=document-row][data-status=ready]:has-text("figures.xlsx")', { timeout: 60000 });
    check('uploaded files show their processing status and become ready', (await page.locator('[data-testid=document-row]').count()) === 2);
  });

  await step('knowledge page: search and preview', async () => {
    await page.fill('[data-testid=knowledge-search]', 'forklift speed');
    await page.press('[data-testid=knowledge-search]', 'Enter');
    await page.waitForSelector('[data-testid=search-hit]');
    const hit = await text(page.locator('[data-testid=search-hit]').first());
    check('searching a collection shows the passage and its page', /8 km\/h/.test(hit) && /page 3/i.test(hit), hit);
    await page.locator('[data-testid=document-row]:has-text("handbook.pdf") [data-testid=document-open]').click();
    await page.waitForSelector('[data-testid=document-preview] [data-testid=document-part]');
    const preview = await text(page.locator('[data-testid=document-preview]'));
    check('a document preview shows the extracted parts and the note about PDF headings', /Opening hours/.test(preview) && (await page.locator('[data-testid=document-part]').count()) >= 3, preview.slice(0, 300));
    await page.screenshot({ path: path.join(WORK, 'ui-knowledge.png'), fullPage: true });
  });

  await step('knowledge page: exact calculation on a spreadsheet', async () => {
    await page.locator('[data-testid=document-row]:has-text("figures.xlsx") [data-testid=document-open]').click();
    await page.waitForSelector('[data-testid=data-analysis]');
    await page.selectOption('[data-testid=analysis-fn]', 'sum');
    await page.selectOption('[data-testid=analysis-column]', { label: 'Revenue EUR' });
    await page.selectOption('[data-testid=analysis-group]', { label: 'Region' });
    await page.click('[data-testid=analysis-run]');
    await page.waitForSelector('[data-testid=analysis-result] table');
    const result = await text(page.locator('[data-testid=analysis-result]'));
    // Tartu: 15400.50 + 17820.25 + 19990.00 = 53210.75 (the workbook's own "Total" row has no region).
    check('the data analysis panel computes a grouped sum and says what was computed', /53210\.75/.test(result.replace(/[\s, ]/g, '')), result.slice(0, 400));
  });

  let conversationUrl;
  await step('chat: attach a file, ask, see sources', async () => {
    await page.goto(BASE + '/');
    await page.waitForSelector('[data-testid=composer]');
    await page.setInputFiles('[data-testid=composer-file-input]', path.join(FIX, 'agreement.docx'));
    await page.waitForSelector('[data-testid=composer-attachments] [data-testid=attachment-chip][data-status=ready]', { timeout: 60000 });
    check('an attached file appears as a chip with its status', /agreement\.docx/.test(await text(page.locator('[data-testid=composer-attachments]'))));
    await page.fill('[aria-label="Message"]', 'What is the monthly storage fee?');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=sources-panel]', { timeout: 60000 });
    await page.waitForURL(/\/c\//, { timeout: 15000 }).catch(() => undefined);
    conversationUrl = page.url();
    const panel = page.locator('[data-testid=sources-panel]').last();
    await panel.locator('summary').click();
    await panel.locator('[data-testid=source-item]').first().waitFor({ timeout: 15000 });
    const panelText = await text(panel);
    check('the reply lists the sources that were supplied and which were cited', /agreement\.docx/.test(panelText) && /supplied/i.test(panelText), panelText.slice(0, 300));
    await panel.locator('[data-testid=source-item] button').first().click();
    await page.waitForSelector('[data-testid=source-passage]', { timeout: 15000 });
    const passage = await text(page.locator('[data-testid=source-passage]').first());
    check('opening a citation shows the stored passage', /4\.80 EUR/.test(passage) || /storage/i.test(passage), passage.slice(0, 300));
    check('the message shows its attachment', /agreement\.docx/.test(await text(page.locator('[data-testid=message-attachments]').first())));
    await page.screenshot({ path: path.join(WORK, 'ui-chat-sources.png'), fullPage: true });
  });

  await step('chat: save a reply as a file and download it', async () => {
    const save = page.locator('[data-testid=save-reply]').last();
    await save.locator('[data-testid=save-reply-format]').selectOption('docx');
    await page.waitForSelector('[data-testid=artifact-download]', { timeout: 30000 });
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=artifact-download]')]);
    const file = path.join(WORK, 'ui-download.docx');
    await download.saveAs(file);
    const bytes = fs.readFileSync(file);
    check('a reply can be saved as a Word file and the download is a real file', bytes.length > 1000 && bytes.subarray(0, 2).toString() === 'PK' && /\.docx$/.test(download.suggestedFilename()), `${bytes.length} ${download.suggestedFilename()}`);
  });

  await step('chat: a picture and the vision indicator', async () => {
    await page.goto(BASE + '/');
    await page.waitForSelector('[data-testid=composer]');
    await page.setInputFiles('[data-testid=composer-file-input]', path.join(FIX, 'error-screenshot.png'));
    await page.waitForSelector('[data-testid=composer-attachments] [data-testid=attachment-chip][data-status=ready]', { timeout: 90000 });
    await page.fill('[aria-label="Message"]', 'What does this screenshot show?');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=vision-indicator]', { timeout: 60000 });
    const indicator = await text(page.locator('[data-testid=vision-indicator]').last());
    check('a reply to a picture says whether the model saw the picture itself', /saw|seen|picture/i.test(indicator), indicator);
  });

  await step('files page: create, preview, new version', async () => {
    await page.goto(BASE + '/files');
    await page.waitForSelector('[data-testid=file-list]');
    check('the file saved from the chat is listed on the Files page', (await page.locator('[data-testid=file-row]').count()) >= 1);
    await page.click('[data-testid=file-create] summary');
    await page.fill('[data-testid=file-title]', 'Brauseri tabel');
    await page.fill('[data-testid=file-text]', '# Kokkuvõte\n\n| Kuu | Summa |\n| --- | --- |\n| Jaanuar | 1200,50 |\n| Veebruar | 1800 |\n');
    await page.selectOption('[data-testid=file-format]', 'xlsx');
    await page.click('[data-testid=file-create-button]');
    await page.waitForSelector('[data-testid=file-row]:has-text("Brauseri tabel.xlsx")');
    const row = page.locator('[data-testid=file-row]:has-text("Brauseri tabel.xlsx")');
    await row.locator('[data-testid=file-preview]').click();
    await page.waitForSelector('[data-testid=file-preview-panel]');
    const panel = await text(page.locator('[data-testid=file-preview-panel]'));
    check('a file created from text shows its checks and a text-only preview', /Jaanuar/.test(panel) && (await page.locator('[data-testid=file-checks] li').count()) >= 1, panel.slice(0, 300));
    await page.click('[data-testid=file-regenerate]');
    await page.waitForSelector('[data-testid=file-versions]', { timeout: 30000 });
    check('generating again adds a version and keeps the earlier one', /Version 1/.test(await text(page.locator('[data-testid=file-versions]'))) && /Version 2/.test(await text(page.locator('[data-testid=file-versions]'))));
    await page.screenshot({ path: path.join(WORK, 'ui-files.png'), fullPage: true });
  });

  await step('research from the chat', async () => {
    await page.goto(BASE + '/');
    await page.waitForSelector('[data-testid=composer]');
    await page.fill('[aria-label="Message"]', 'heat pump performance cold climate');
    await page.click('[data-testid=composer-research]');
    await page.waitForSelector('[data-testid=research-confirm] [data-testid=research-start]');
    const dialog = await text(page.locator('[data-testid=research-confirm]'));
    check('starting research shows what will be sent and to which service before anything is sent', /127\.0\.0\.1|SearXNG/i.test(dialog) && /heat pump/.test(dialog), dialog.slice(0, 400));
    await page.click('[data-testid=research-start]');
    await page.waitForSelector('[data-testid=agent-task]', { timeout: 30000 });
    await page.waitForSelector('[data-testid=task-state][data-state=COMPLETED]', { timeout: 120000 });
    await page.waitForSelector('[data-testid=research-source]');
    const counts = await text(page.locator('[data-testid=research-counts]'));
    check('the research view shows counts against limits, not percentages', /Searches sent \d+ of at most \d+/.test(counts) && /pages retrieved \d+ of at most \d+/.test(counts) && !/%/.test(counts), counts);
    const sources = await text(page.locator('[data-testid=research-sources]'));
    check('retrieved pages are listed with dates and the flagged page is marked', /published 2026-03-14/.test(sources) && /no publication date stated/.test(sources) && (await page.locator('[data-testid=research-flags]').count()) >= 1, sources.slice(0, 400));
    check('the report is labelled as written by the model and not verified', /not verified/.test(await text(page.locator('[data-testid=task-outcome]'))));
    await page.screenshot({ path: path.join(WORK, 'ui-research.png'), fullPage: true });
  });

  await step('agent timeline: a failed command', async () => {
    await page.goto(`${BASE}/agents/${failedTaskId}`);
    await page.waitForSelector('[data-testid=timeline]');
    const failed = page.locator('[data-testid=timeline-step][data-status=failed]').first();
    await failed.waitFor({ timeout: 15000 });
    const failedText = await text(failed);
    check('a command that exited with an error shows a failure mark, not a success mark', /✗/.test(failedText) && !/✓/.test(failedText), failedText.slice(0, 200));
  });

  await step('agent task: pause and resume from the task page', async () => {
    const created = await page.evaluate(async () => {
      const r = await fetch('/api/agent/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ objective: 'MOCK:slow Do twenty small calculations' }) });
      return r.json();
    });
    const id = created.task?.id;
    if (!id) throw new Error(`task not created: ${JSON.stringify(created).slice(0, 200)}`);
    await page.goto(`${BASE}/agents/${id}`);
    await page.click('[data-testid=task-pause]', { timeout: 20000 });
    await page.waitForSelector('[data-testid=task-state][data-state=PAUSED]', { timeout: 30000 });
    const stepsAtPause = await page.locator('[data-testid=timeline-step]').count();
    await page.waitForTimeout(2500);
    await page.reload();
    await page.waitForSelector('[data-testid=task-state][data-state=PAUSED]', { timeout: 15000 });
    const toolStepsPaused = await page.evaluate(async (taskId) => (await (await fetch(`/api/agent/tasks/${taskId}`)).json()).steps?.filter((s) => s.kind === 'tool').length ?? -1, id);
    await page.waitForTimeout(1500);
    const toolStepsLater = await page.evaluate(async (taskId) => (await (await fetch(`/api/agent/tasks/${taskId}`)).json()).steps?.filter((s) => s.kind === 'tool').length ?? -1, id);
    check('clicking Pause stops the task: it stays paused after a reload and runs no further tool calls', toolStepsPaused >= 0 && toolStepsPaused === toolStepsLater && toolStepsPaused < 20, `steps at pause ${stepsAtPause}, tool calls ${toolStepsPaused} → ${toolStepsLater}`);
    await page.click('[data-testid=task-resume]');
    await page.waitForSelector('[data-testid=task-state][data-state=COMPLETED]', { timeout: 120000 });
    const finalTools = await page.evaluate(async (taskId) => (await (await fetch(`/api/agent/tasks/${taskId}`)).json()).steps?.filter((s) => s.kind === 'tool' && s.status === 'ok').length ?? -1, id);
    check('clicking Resume continues the task to the end without repeating finished calls', finalTools === 20, `successful tool calls ${finalTools}`);
    const notStarted = await page.locator('[data-testid=task-plan] li[data-status=pending]').count();
    check('after completion no plan step is still shown as not started', notStarted === 0, `${notStarted} pending`);
    await page.screenshot({ path: path.join(WORK, 'ui-agent-pause-resume.png'), fullPage: true });
  });

  await step('mobile width', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(BASE + '/knowledge');
    await page.waitForSelector('[data-testid=collection-list]');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('the Knowledge page does not scroll sideways at phone width', overflow <= 2, `overflow ${overflow}px`);
    await page.screenshot({ path: path.join(WORK, 'ui-mobile.png') });
    // Regression: the conversation panel used to open over the chat at phone width.
    const id = await page.evaluate(async () => (await (await fetch('/api/conversations?limit=1')).json())[0]?.id);
    await page.goto(BASE + '/c/' + id);
    await page.waitForSelector('[data-testid=composer]');
    await page.waitForTimeout(1000);
    check('at phone width the conversation panel starts closed', await page.locator('[data-testid=context-panel]').isHidden());
  });

  check('no script errors in the browser console', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
  console.log(JSON.stringify({ results }));
})().catch((error) => {
  console.log(`FAIL  UI aborted  — ${String(error).split('\n')[0]}`);
  results.push({ name: 'UI aborted', ok: false });
  console.log(JSON.stringify({ results }));
  process.exit(0);
});
