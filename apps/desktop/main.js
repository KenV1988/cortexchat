// Electron main process of the CortexChat desktop application.
//
// It checks prerequisites, starts the services the application owns (the
// CortexChat backend; Ollama when it is installed but not running), waits
// until the backend is really ready, opens the window and keeps watching.
// The decisions live in ./lib as plain Node modules with unit tests; this
// file connects them to Electron.
const { app, BrowserWindow, Menu, Tray, Notification, dialog, shell, ipcMain, nativeImage, nativeTheme, safeStorage, screen, session } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { ServiceManager } = require('./lib/services');
const { OwnershipLedger } = require('./lib/ownership');
const { FileLogger } = require('./lib/logger');
const { clampToDisplays, loadWindowState, saveWindowState, MIN } = require('./lib/windowState');
const { DesktopSettings } = require('./lib/settings');
const { SecretStore, SECRET_NAMES, migrateEnvFile, findEnvSecrets } = require('./lib/secrets');
const { checkPrerequisites, checkConfiguration } = require('./lib/prereq');
const { resolveLanguage, translator } = require('./lib/i18n');
const { TaskWatcher, summarize } = require('./lib/taskWatcher');
const { getJson } = require('./lib/readiness');
const selftest = require('./lib/selftest');
const { StartupGate, windowBackground, startingPage } = require('./lib/startup');

/** Set when started for automated verification; see lib/selftest.js. */
const SELFTEST = selftest.parseArgs(process.argv);

app.setName('CortexChat');
/** A separate data folder for the installation check; see lib/selftest.js parseProfile. */
const PROFILE = selftest.parseProfile(process.argv);
if (selftest.profileRequested(process.argv) && !PROFILE) {
  // A separate profile was asked for but its folder is unusable: stop rather than open the user's own data.
  process.stderr.write('CortexChat: --cortexchat-profile must name an existing absolute folder; not starting.\n');
  app.exit(2);
  return;
}
if (PROFILE) app.setPath('userData', PROFILE);
if (process.platform === 'win32') app.setAppUserModelId('com.kenv1988.cortexchat');

// One instance per user: a second start focuses the first window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

const userData = app.getPath('userData');
const settings = new DesktopSettings(path.join(userData, 'desktop-settings.json'));
const cipher = {
  available: () => safeStorage.isEncryptionAvailable(),
  backend: () => (process.platform === 'linux' && safeStorage.getSelectedStorageBackend ? safeStorage.getSelectedStorageBackend() : 'os'),
  encrypt: (text) => safeStorage.encryptString(text),
  decrypt: (buffer) => safeStorage.decryptString(buffer),
};
let secrets; // created after `ready`: safeStorage is not usable before
const logger = new FileLogger(path.join(userData, 'logs'), { secrets: () => (secrets ? secrets.values() : []), home: os.homedir() });
const ledger = new OwnershipLedger(path.join(userData, 'services.json'));
const windowStateFile = path.join(userData, 'window-state.json');

let t = translator('en');
let mainWindow;
/** Shown from the start until the main window has painted (lib/startup.js). */
let startingWindow;
const startup = new StartupGate();
let tray;
let services;
let pollTimer;
let quitting = false;
let ollamaState = 'not-managed';
const watcher = new TaskWatcher();
let taskSummary = { active: 0, waiting: 0 };
let backgroundPaused = false;

const webDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', '..', 'dist-deploy', 'web'));
const iconPath = () => path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
/** An optional settings file next to the data (the installed app has no repository `.env`). */
const envFile = () => path.join(userData, '.env');

function readEnvFile() {
  const out = {};
  try {
    for (const line of fs.readFileSync(envFile(), 'utf8').split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!m || /^\s*#/.test(line)) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, '').trim();
      if (v) out[m[1]] = v;
    }
  } catch {
    // No file: defaults.
  }
  return out;
}

function backendEnvironment() {
  const dir = webDir();
  const fileEnv = readEnvFile();
  const { env: secretEnv, unreadable } = secrets.environment();
  const env = {
    ...process.env,
    ...fileEnv,
    ...secretEnv, // secure storage wins over the file
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    CORTEXCHAT_WEB_DIR: dir,
    CORTEXCHAT_DESKTOP: '1',
    CORTEXCHAT_SECRET_STORE: secrets.available() ? 'os-keystore' : 'env-file',
    // Chats, memories and documents live in the per-user data folder, so
    // updates and reinstalls never touch them.
    DATABASE_PATH: path.join(userData, 'cortexchat.sqlite'),
    MODEL_REGISTRY_PATH: path.join(dir, 'models.yaml'),
    DB_MIGRATIONS_DIR: path.join(dir, 'drizzle'),
  };
  return { env, unreadable };
}

// ---------- dialogs ----------

async function showStartError(error) {
  const code = error && error.code ? error.code : 'BACKEND_EXITED';
  const known = t(`error.${code}`, error);
  const message = known === `error.${code}` ? t('error.BACKEND_EXITED') : known;
  logger.error('shell', `start failed: ${code}: ${error && error.message}`);
  const { response } = await dialog.showMessageBox({
    type: 'error',
    title: t('error.title'),
    message: t('error.title'),
    detail: `${message}\n\n${t('error.dataSafe')}`,
    buttons: [t('retry'), t('openLogs'), t('quit')],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (response === 1) await shell.openPath(logger.dir);
  return response === 0 ? 'retry' : response === 1 ? 'retry-after-logs' : 'quit';
}

async function showWarnings(codes) {
  if (codes.length === 0) return;
  await dialog.showMessageBox({ type: 'warning', title: t('warn.title'), message: t('warn.title'), detail: codes.map((w) => t(`warn.${w.code}`, w)).join('\n\n'), buttons: [t('continue')], noLink: true });
}

async function offerEnvMigration() {
  if (settings.get().envMigrationOffered || !secrets.available()) return;
  let names = [];
  try {
    names = Object.keys(findEnvSecrets(fs.readFileSync(envFile(), 'utf8')));
  } catch {
    return; // no file: ask again if one appears later
  }
  if (names.length === 0) return;
  settings.update({ envMigrationOffered: true });
  const { response } = await dialog.showMessageBox({ type: 'question', title: t('migrate.title'), message: t('migrate.title'), detail: t('migrate.body', { names: names.join(', ') }), buttons: [t('migrate.yes'), t('migrate.no')], defaultId: 0, cancelId: 1, noLink: true });
  if (response !== 0) return;
  try {
    const result = migrateEnvFile(envFile(), secrets);
    logger.info('secrets', `moved ${result.moved.length} value(s) to secure storage${result.reason ? ` (${result.reason})` : ''}`);
    if (result.moved.length === 0) await dialog.showMessageBox({ type: 'warning', message: t('migrate.failed'), buttons: [t('ok')] });
  } catch (error) {
    logger.error('secrets', `migration failed: ${error.code ?? 'error'}`);
    await dialog.showMessageBox({ type: 'warning', message: t('migrate.failed'), buttons: [t('ok')] });
  }
}

// ---------- services ----------

async function startServices() {
  for (;;) {
    try {
      const { env, unreadable } = backendEnvironment();
      const pre = checkPrerequisites({ dataDir: userData, webDir: webDir() });
      const config = checkConfiguration(env);
      const blocking = [...pre.blocking, ...config];
      if (blocking.length > 0) throw Object.assign(new Error(blocking[0].code), blocking[0]);

      services = new ServiceManager({
        ledger,
        logger,
        onFatal: (error) => void showStartError(error).then((choice) => (choice === 'quit' ? quit() : relaunch())),
        onRestarted: () => mainWindow && !mainWindow.isDestroyed() && mainWindow.reload(),
      });
      for (const record of ledger.stale(services.session)) {
        // Left by a run that did not end cleanly. Not stopped by process id: it may be another program now.
        logger.warn('shell', `service record from an earlier run: ${record.name}`);
        ledger.release(record.name);
      }

      const ollama = await services.ensureOllama({ baseUrl: env.OLLAMA_BASE_URL || undefined, manage: settings.get().manageOllama });
      ollamaState = { use: 'already-running', started: 'started-by-app', missing: 'not-installed', leave: 'not-managed', 'start-failed': 'start-failed' }[ollama.action] ?? 'not-managed';

      const started = await services.startBackend({ command: process.execPath, args: [path.join(__dirname, 'server-entry.js')], env, cwd: webDir() });
      const warnings = [...pre.warnings];
      if (started.preferredTaken) logger.info('shell', `preferred port in use; using ${started.port}`);
      if (unreadable.length > 0) warnings.push({ code: 'SECRETS_UNREADABLE', names: unreadable.join(', ') });
      return warnings;
    } catch (error) {
      if (services) await services.stopAll({ graceMs: 1000 }).catch(() => {});
      if (SELFTEST) {
        writeSelftest({ ok: false, startError: `${error.code ?? ''} ${error.message}`.trim() });
        return null;
      }
      const choice = await showStartError(error);
      if (choice === 'quit') return null;
    }
  }
}

function relaunch() {
  app.relaunch();
  quit();
}

function quit() {
  quitting = true;
  app.quit();
}

function backendRequest(method, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host: '127.0.0.1', port: services.port, path: pathname, method, timeout: 15000, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          let json;
          try {
            json = JSON.parse(buffer.toString('utf8'));
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode, json, buffer });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ---------- window ----------

function send(command) {
  showWindow();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cortex:command', command);
}

function navigate(pathname) {
  showWindow();
  if (mainWindow && !mainWindow.isDestroyed()) void mainWindow.loadURL(`${services.origin}${pathname}`);
}

function showWindow() {
  // Still starting: never open a window onto a service that does not answer yet (it would stay
  // black beside the real one). The request is remembered and the starting window is brought forward.
  if (startup.request() === 'wait') {
    if (startingWindow && !startingWindow.isDestroyed()) {
      startingWindow.show();
      startingWindow.focus();
    }
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** A small window, shown at once, that says the app is starting. Static text, no script, no backend. */
function showStartingWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  startingWindow = new BrowserWindow({
    width: 380,
    height: 190,
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    center: true,
    title: selftest.profileTitle('CortexChat', PROFILE),
    icon: iconPath(),
    backgroundColor: windowBackground(dark),
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: false, webviewTag: false, spellcheck: false },
  });
  startingWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  startingWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  startingWindow.once('ready-to-show', () => startingWindow && !startingWindow.isDestroyed() && startingWindow.show());
  startingWindow.on('closed', () => {
    startingWindow = undefined;
  });
  const lang = resolveLanguage(settings.get().language, app.getLocale());
  const html = startingPage({ lang, title: t('starting.title'), body: t('starting.body'), dark });
  void startingWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function closeStartingWindow() {
  if (startingWindow && !startingWindow.isDestroyed()) startingWindow.destroy();
  startingWindow = undefined;
}

function createWindow() {
  // From here on, a request to show the app shows this window.
  startup.open();
  const state =clampToDisplays(loadWindowState(windowStateFile), screen.getAllDisplays().map((d) => d.workArea));
  mainWindow = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: MIN.width,
    minHeight: MIN.height,
    title: selftest.profileTitle('CortexChat', PROFILE),
    icon: iconPath(),
    show: false,
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true,
    },
  });
  if (state.maximized) mainWindow.maximize();
  if (state.fullScreen) mainWindow.setFullScreen(true);
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    closeStartingWindow();
  });
  if (PROFILE) {
    // A test profile's window says so in its title, whatever the page calls itself.
    mainWindow.on('page-title-updated', (event, title) => {
      event.preventDefault();
      mainWindow.setTitle(selftest.profileTitle(title, PROFILE));
    });
  }

  const origin = services.origin;
  const sameOrigin = (url) => {
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  };
  // The window shows the application and nothing else. Other addresses open in the system browser.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (sameOrigin(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !sameOrigin(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());

  const remember = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const normal = mainWindow.getNormalBounds();
    saveWindowState(windowStateFile, { ...normal, maximized: mainWindow.isMaximized(), fullScreen: mainWindow.isFullScreen() });
  };
  let saveTimer;
  const rememberSoon = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(remember, 500);
  };
  mainWindow.on('resize', rememberSoon);
  mainWindow.on('move', rememberSoon);

  mainWindow.on('close', (event) => {
    remember();
    const s = settings.get();
    if (quitting || !(s.tray && s.closeToTray)) return;
    // Kept in the notification area only because the user switched that on.
    event.preventDefault();
    mainWindow.hide();
    if (!s.closeToTrayExplained) {
      settings.update({ closeToTrayExplained: true });
      void dialog.showMessageBox({ type: 'info', title: t('closeToTray.title'), message: t('closeToTray.title'), detail: t('closeToTray.body'), buttons: [t('ok')] });
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });

  void mainWindow.loadURL(`${origin}/`);
}

function configureSession() {
  const origin = () => services.origin;
  const allowed = (permission, requestingUrl) => {
    let same = false;
    try {
      same = new URL(requestingUrl).origin === origin();
    } catch {
      same = false;
    }
    if (!same) return false;
    if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write' || permission === 'fullscreen') return true;
    // The microphone only after the user switched dictation on.
    if (permission === 'media') return settings.get().dictation === true;
    return false;
  };
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === 'media' && details && Array.isArray(details.mediaTypes) && details.mediaTypes.includes('video')) return callback(false);
    callback(allowed(permission, (details && details.requestingUrl) || wc.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allowed(permission, requestingOrigin));
  // Nothing is downloaded silently: a download from the app's own pages asks where to save.
  session.defaultSession.on('will-download', (_event, item) => item.setSaveDialogOptions({ title: 'CortexChat' }));
}

// ---------- menu, tray, notifications ----------

function buildMenu() {
  const template = [
    {
      label: t('menu.file'),
      submenu: [
        { label: t('menu.newChat'), accelerator: 'CmdOrCtrl+N', click: () => send('new-chat') },
        { label: t('menu.settings'), accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { label: t('menu.exit'), accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Alt+F4', click: quit },
      ],
    },
    { label: t('menu.edit'), role: 'editMenu' },
    {
      label: t('menu.view'),
      submenu: [
        { label: t('menu.reload'), accelerator: 'CmdOrCtrl+R', click: () => mainWindow && mainWindow.reload() },
        { type: 'separator' },
        { label: t('menu.zoomIn'), role: 'zoomIn' },
        { label: t('menu.zoomOut'), role: 'zoomOut' },
        { label: t('menu.zoomReset'), role: 'resetZoom' },
        { type: 'separator' },
        { label: t('menu.fullScreen'), role: 'togglefullscreen' },
      ],
    },
    {
      label: t('menu.help'),
      submenu: [
        { label: t('menu.shortcuts'), accelerator: 'CmdOrCtrl+/', click: () => send('shortcuts') },
        { label: t('menu.diagnostics'), click: () => send('diagnostics') },
        { label: t('menu.logs'), click: () => void shell.openPath(logger.dir) },
        { type: 'separator' },
        { label: t('menu.about'), click: () => void dialog.showMessageBox({ type: 'info', title: t('menu.about'), message: 'CortexChat', detail: t('about.detail', { version: app.getVersion() }), buttons: [t('ok')] }) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function trayMenu() {
  const n = taskSummary.active;
  const tasksLabel = n === 0 ? t('tray.tasks.none') : n === 1 ? t('tray.tasks.one') : t('tray.tasks.many', { n });
  return Menu.buildFromTemplate([
    { label: t('tray.open'), click: showWindow },
    { label: t('tray.newChat'), click: () => send('new-chat') },
    { type: 'separator' },
    { label: tasksLabel, click: () => navigate('/agents') },
    {
      label: t('tray.pause'),
      type: 'checkbox',
      checked: backgroundPaused,
      click: async (item) => {
        try {
          const answer = await backendRequest('POST', '/api/system/background', { paused: item.checked });
          if (answer.status === 200 && answer.json) backgroundPaused = answer.json.paused === true;
        } catch (error) {
          logger.warn('tray', `could not change background processing: ${error.message}`);
        }
        refreshTray();
      },
    },
    { type: 'separator' },
    { label: t('tray.exit'), click: quit },
  ]);
}

function refreshTray() {
  const wanted = settings.get().tray;
  if (!wanted) {
    if (tray) tray.destroy();
    tray = undefined;
    return;
  }
  if (!tray) {
    const image = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 });
    tray = new Tray(image);
    tray.setToolTip('CortexChat');
    tray.on('click', showWindow);
  }
  tray.setContextMenu(trayMenu());
}

function notify(title, body) {
  if (!settings.get().notifications || !Notification.isSupported()) return false;
  const n = new Notification({ title: String(title).slice(0, 120), body: String(body ?? '').slice(0, 300), icon: iconPath() });
  n.on('click', showWindow);
  n.show();
  return true;
}

/** Polls only while the tray or notifications are on; otherwise the shell makes no periodic requests. */
function refreshPolling() {
  clearInterval(pollTimer);
  pollTimer = undefined;
  const s = settings.get();
  if (!s.tray && !s.notifications) return;
  const tick = async () => {
    if (!services || quitting) return;
    try {
      const answer = await getJson(`${services.origin}/api/agent/tasks`, { timeoutMs: 8000 });
      const tasks = answer.status === 200 && answer.body ? answer.body.tasks : [];
      taskSummary = summarize(tasks);
      for (const event of watcher.update(tasks)) notify(t(`notify.${event.kind}`), t('notify.body'));
      if (settings.get().tray) {
        const background = await getJson(`${services.origin}/api/system/background`, { timeoutMs: 8000 });
        if (background.status === 200 && background.body) backgroundPaused = background.body.paused === true;
        refreshTray();
      }
    } catch {
      // The backend is busy or restarting; the next tick tries again.
    }
  };
  pollTimer = setInterval(tick, 10000);
  void tick();
}

function applyShellSettings() {
  const s = settings.get();
  t = translator(resolveLanguage(s.language, app.getLocale()));
  buildMenu();
  refreshTray();
  refreshPolling();
  if (app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin')) {
    app.setLoginItemSettings({ openAtLogin: s.launchAtStartup });
  }
}

// ---------- bridge ----------

function registerBridge() {
  // Every call must come from the application's own page in the main window.
  const handle = (channel, fn) =>
    ipcMain.handle(`cortex:${channel}`, async (event, ...args) => {
      let ok = false;
      try {
        ok = Boolean(mainWindow) && event.sender === mainWindow.webContents && new URL(event.senderFrame.url).origin === services.origin;
      } catch {
        ok = false;
      }
      if (!ok) throw new Error('not allowed');
      return fn(...args);
    });
  const publicSettings = () => {
    const { closeToTrayExplained: _a, envMigrationOffered: _b, ...rest } = settings.get();
    return rest;
  };

  handle('version', () => app.getVersion());
  handle('chooseFiles', async (options = {}) => {
    const extensions = Array.isArray(options.extensions) ? options.extensions.filter((e) => typeof e === 'string' && /^[a-z0-9]{1,10}$/i.test(e)).slice(0, 60) : [];
    const result = await dialog.showOpenDialog(mainWindow, {
      title: typeof options.title === 'string' ? options.title.slice(0, 120) : undefined,
      properties: ['openFile', ...(options.multiple ? ['multiSelections'] : [])],
      ...(extensions.length ? { filters: [{ name: 'Files', extensions }] } : {}),
    });
    if (result.canceled) return [];
    return result.filePaths.slice(0, 200).map((p) => {
      let sizeBytes = 0;
      try {
        sizeBytes = fs.statSync(p).size;
      } catch {
        sizeBytes = 0;
      }
      return { path: p, name: path.basename(p), sizeBytes };
    });
  });
  handle('chooseFolder', async (options = {}) => {
    const result = await dialog.showOpenDialog(mainWindow, { title: typeof options.title === 'string' ? options.title.slice(0, 120) : undefined, properties: ['openDirectory'] });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  handle('exportArtifact', async (artifactId, suggestedName) => {
    if (typeof artifactId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(artifactId)) return { saved: false, error: 'invalid file' };
    const name = path.basename(String(suggestedName ?? 'file')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 200) || 'file';
    // The save dialog is the user's approval of this exact location, including replacing an existing file.
    const result = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath('documents'), name) });
    if (result.canceled || !result.filePath) return { saved: false };
    const answer = await backendRequest('GET', `/api/artifacts/${artifactId}/file`);
    if (answer.status !== 200) return { saved: false, error: (answer.json && answer.json.error) || 'the file could not be read' };
    const tmp = `${result.filePath}.cortexchat-part`;
    try {
      fs.writeFileSync(tmp, answer.buffer);
      fs.renameSync(tmp, result.filePath);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      return { saved: false, error: error.code || 'could not write the file' };
    }
    return { saved: true, path: result.filePath };
  });
  handle('showLogFolder', async () => {
    await shell.openPath(logger.dir);
  });
  handle('getSettings', () => publicSettings());
  handle('updateSettings', (patch) => {
    const { closeToTrayExplained: _a, envMigrationOffered: _b, ...allowed } = patch && typeof patch === 'object' ? patch : {};
    settings.update(allowed);
    applyShellSettings();
    return publicSettings();
  });
  handle('notify', (title, body) => notify(title, body));
  handle('secrets.status', () => ({ available: secrets.available(), set: secrets.status() }));
  const applyToBackend = async (name, value) => {
    try {
      const answer = await backendRequest('POST', '/api/secrets', { name, value }, { 'x-cortexchat-desktop': services.token });
      return answer.status === 200 && answer.json && answer.json.applied === 'now' ? 'now' : 'next-start';
    } catch {
      return 'next-start';
    }
  };
  handle('secrets.set', async (name, value) => {
    if (!SECRET_NAMES.includes(name)) throw new Error('unknown name');
    secrets.set(name, value);
    logger.info('secrets', `stored ${name}`);
    return { applied: await applyToBackend(name, value) };
  });
  handle('secrets.remove', async (name) => {
    if (!SECRET_NAMES.includes(name)) throw new Error('unknown name');
    secrets.remove(name);
    logger.info('secrets', `removed ${name}`);
    return { applied: await applyToBackend(name, null) };
  });
  handle('services', () => ({ port: services.port, ollama: ollamaState }));
  handle('restartBackend', () => relaunch());
}

// ---------- lifecycle ----------

app.on('second-instance', showWindow);
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

app.whenReady().then(async () => {
  secrets = new SecretStore(path.join(userData, 'secrets.json'), cipher);
  t = translator(resolveLanguage(settings.get().language, app.getLocale()));
  logger.info('shell', `CortexChat ${app.getVersion()} starting on ${process.platform} ${os.release()}`);
  if (!SELFTEST) await offerEnvMigration();
  // The service can take a while after the computer starts; show that the app is on its way.
  if (!SELFTEST) showStartingWindow();
  const warnings = await startServices();
  if (warnings === null) return quit();
  configureSession();
  registerBridge();
  applyShellSettings();
  createWindow();
  if (SELFTEST) return void runSelftest(warnings);
  await showWarnings(warnings);
});

// ---------- automated verification (lib/selftest.js) ----------

function writeSelftest(result) {
  try {
    fs.mkdirSync(path.dirname(SELFTEST.file), { recursive: true });
    fs.writeFileSync(SELFTEST.file, JSON.stringify({ version: app.getVersion(), platform: process.platform, packaged: app.isPackaged, phase: SELFTEST.phase, ...result }, null, 2));
  } catch (error) {
    logger.error('selftest', `could not write the result: ${error.message}`);
  }
}

async function runSelftest(warnings) {
  const result = { warnings: warnings.map((w) => w.code) };
  try {
    await new Promise((resolve) => {
      if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', resolve);
      else resolve();
      setTimeout(resolve, 60000);
    });
    const bounds = mainWindow.getBounds();
    result.window = {
      visible: mainWindow.isVisible(),
      title: mainWindow.getTitle(),
      url: mainWindow.webContents.getURL().replace(/:\d+/, ':<port>'),
      width: bounds.width,
      height: bounds.height,
      contextIsolation: mainWindow.webContents.getLastWebPreferences().contextIsolation,
      sandbox: mainWindow.webContents.getLastWebPreferences().sandbox,
      nodeIntegration: mainWindow.webContents.getLastWebPreferences().nodeIntegration,
    };
    result.page = await mainWindow.webContents.executeJavaScript(
      `({ lang: document.documentElement.lang, hasSidebar: !!document.querySelector('[data-testid=sidebar]'), hasStatus: !!document.querySelector('[data-testid=status-bar]'), bridge: typeof window.cortexDesktop, title: document.title })`,
    );
    mainWindow.minimize();
    result.window.minimized = mainWindow.isMinimized();
    mainWindow.restore();
    mainWindow.maximize();
    result.window.maximized = mainWindow.isMaximized();
    mainWindow.unmaximize();
    const menu = Menu.getApplicationMenu();
    result.menu = menu ? menu.items.map((item) => item.label) : [];
    // The tray is off by default; switch it on for this check only.
    const before = settings.get().tray;
    settings.update({ tray: true });
    refreshTray();
    result.tray = { created: !!tray && !tray.isDestroyed() };
    settings.update({ tray: before });
    refreshTray();
    result.tray.removedWhenOff = !tray;
    result.notificationsSupported = Notification.isSupported();
    result.loginItem = app.isPackaged ? app.getLoginItemSettings().openAtLogin : 'not-packaged';
    const health = await backendRequest('GET', '/api/health');
    result.backend = { status: health.status, database: health.json && health.json.database, port: services.port, pid: services.backend ? services.backend.pid : null };
    result.ollama = ollamaState;
    result.secrets = selftest.checkSecrets(cipher, SELFTEST.phase);
    result.canaryInDataFolder = selftest.scanForCanary([userData]);
    result.ok =
      result.window.visible &&
      result.page.hasSidebar &&
      result.page.bridge === 'object' &&
      result.window.contextIsolation === true &&
      result.window.nodeIntegration !== true &&
      result.menu.length > 0 &&
      result.tray.created &&
      result.tray.removedWhenOff &&
      health.status === 200 &&
      result.canaryInDataFolder.length === 0 &&
      !result.secrets.error &&
      (SELFTEST.phase === 'write'
        ? result.secrets.roundTrip === true && result.secrets.plaintextInFile === false && result.secrets.corruptedReported === true
        : result.secrets.persistedAcrossRestart === true && result.secrets.removed === true);
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }
  writeSelftest(result);
  logger.info('selftest', `finished: ${result.ok ? 'ok' : 'FAILED'}`);
  quit();
}

app.on('activate', () => services && showWindow());

app.on('window-all-closed', () => {
  // With the window closed and no tray there is nothing left to come back to.
  if (!(settings.get().tray && settings.get().closeToTray)) quit();
});

let stopped = false;
app.on('before-quit', (event) => {
  quitting = true;
  if (stopped || !services) return;
  // Stop the services this application started, then really quit.
  event.preventDefault();
  clearInterval(pollTimer);
  services
    .stopAll()
    .catch((error) => logger.error('shell', `stop failed: ${error.message}`))
    .finally(() => {
      stopped = true;
      logger.info('shell', 'stopped');
      app.quit();
    });
});
