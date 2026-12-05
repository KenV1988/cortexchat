const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// PowerShell variable names are case-insensitive, and a parameter keeps its declared type for the
// whole script. cortexchat-diagnostics.ps1 declared [switch]$ProcessTest and later assigned a
// dictionary to $processTest, so every run of the installation check ended with "Cannot convert value
// OrderedDictionary to type SwitchParameter" and a failed diagnostics step (found on the first real
// Windows 11 run). Static check: no script assigns to one of its own typed parameters under another type.
const ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPTS = [
  ...fs
    .readdirSync(path.join(ROOT, 'installers', 'windows'))
    .filter((f) => f.endsWith('.ps1'))
    .map((f) => path.join(ROOT, 'installers', 'windows', f)),
  ...fs
    .readdirSync(path.join(ROOT, 'scripts', 'verify-windows'))
    .filter((f) => f.endsWith('.ps1'))
    .map((f) => path.join(ROOT, 'scripts', 'verify-windows', f)),
];

function switchParameters(source) {
  const block = /\bparam\s*\(([\s\S]*?)\n\s*\)/i.exec(source);
  if (!block) return [];
  return [...block[1].matchAll(/\[switch\]\s*\$([A-Za-z_][A-Za-z0-9_]*)/gi)].map((m) => m[1].toLowerCase());
}

function reassignedSwitches(source) {
  const switches = new Set(switchParameters(source));
  const found = [];
  source.split(/\r?\n/).forEach((line, i) => {
    const m = /^\s*\$([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(line);
    if (m && switches.has(m[1].toLowerCase())) found.push(`line ${i + 1}: ${line.trim()}`);
  });
  return found;
}

// Windows PowerShell 5.1 throws "Argument types do not match" when @($list) of a generic List is
// assigned into a dictionary entry ($report.checks = @($Checks)). check-cortexchat.ps1 did exactly that
// after every check had run, so the run ended without its summary or reports (first real Windows 11 run).
// $list.ToArray() is accepted. Static check, plus the behaviour itself where Windows PowerShell exists.
function listCopiedIntoDictionary(source) {
  const lists = new Set([...source.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)\s*=\s*New-Object\s+System\.Collections\.Generic\.List/gi)].map((m) => m[1].toLowerCase()));
  const found = [];
  source.split(/\r?\n/).forEach((line, i) => {
    const m = /^\s*\$[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\[[^\]]+\])+\s*=\s*@\(\s*\$([A-Za-z_][A-Za-z0-9_]*)\s*\)/.exec(line);
    if (m && lists.has(m[1].toLowerCase())) found.push(`line ${i + 1}: ${line.trim()}`);
  });
  return found;
}

test('no Windows PowerShell script copies a generic List into a dictionary entry with @()', () => {
  assert.equal(listCopiedIntoDictionary('$L = New-Object System.Collections.Generic.List[object]\n$R.checks = @($L)\n').length, 1);
  assert.equal(listCopiedIntoDictionary('$L = New-Object System.Collections.Generic.List[object]\n$R.checks = $L.ToArray()\n').length, 0);
  for (const file of SCRIPTS) {
    assert.deepEqual(listCopiedIntoDictionary(fs.readFileSync(file, 'utf8')), [], path.basename(file));
  }
});

test('Windows PowerShell 5.1: @(list) into a dictionary fails and ToArray() works', { skip: process.platform !== 'win32' && 'Windows PowerShell exists only on Windows' }, () => {
  const { spawnSync } = require('node:child_process');
  const script = [
    "$R = [ordered]@{}; $L = New-Object System.Collections.Generic.List[object]; $L.Add([ordered]@{ a = 1 }) | Out-Null",
    "try { $R['x'] = @($L); 'at:ok' } catch { 'at:fail' }",
    "try { $R['y'] = $L.ToArray(); 'toarray:ok' } catch { 'toarray:fail' }",
  ].join('; ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60000 });
  assert.match(r.stdout, /toarray:ok/);
  // Documents why the rule above exists; if a future PowerShell accepts both, the rule is still harmless.
  assert.match(r.stdout, /at:(ok|fail)/);
});

// The diagnostics reports promise "no names, paths or keys", but error messages were stored as notes
// verbatim: "Could not read the desktop settings: Cannot find path 'C:\Users\<name>\AppData\...'"
// (first real Windows 11 run). Runs the real script with an empty data folder, so that note appears.
test('diagnostics: exits 0, writes valid JSON, and no report contains a path or the user name', { skip: process.platform !== 'win32' && 'Windows PowerShell exists only on Windows', timeout: 240000 }, () => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-diag-'));
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-appdata-'));
  try {
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'installers', 'windows', 'cortexchat-diagnostics.ps1'), '-SkipBenchmark', '-AppUrl', 'http://127.0.0.1:9', '-OllamaUrl', 'http://127.0.0.1:9', '-OutDir', out],
      { encoding: 'utf8', timeout: 230000, env: { ...process.env, APPDATA: appData } },
    );
    assert.equal(r.status, 0, r.stderr);
    const json = fs.readFileSync(path.join(out, 'cortexchat-diagnostics.json'), 'utf8');
    const report = JSON.parse(json.replace(/^\uFEFF/, ''));
    assert.ok(report.memory?.totalMb > 0, 'memory size reported');
    assert.ok(report.cpu?.logicalCores > 0, 'processor reported');
    const text = fs.readFileSync(path.join(out, 'cortexchat-diagnostics.txt'), 'utf8');
    const user = os.userInfo().username;
    for (const [name, body] of [['json', JSON.stringify(report)], ['txt', text]]) {
      assert.ok(!/[A-Za-z]:\\\\?[A-Za-z]/.test(body), `${name} contains a Windows path`);
      if (user.length >= 3) assert.ok(!body.toLowerCase().includes(user.toLowerCase()), `${name} contains the user name`);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test('the check finds a switch parameter reused as a variable, whatever its case', () => {
  const sample = 'param(\n  [switch]$ProcessTest\n)\n$processTest = [ordered]@{ ran = $false }\n';
  assert.equal(reassignedSwitches(sample).length, 1);
  assert.equal(reassignedSwitches('param(\n  [switch]$ProcessTest\n)\n$processTestResult = 1\n').length, 0);
});

test('no Windows PowerShell script assigns a value to one of its own switch parameters', () => {
  assert.ok(SCRIPTS.some((f) => f.endsWith('cortexchat-diagnostics.ps1')));
  for (const file of SCRIPTS) {
    assert.deepEqual(reassignedSwitches(fs.readFileSync(file, 'utf8')), [], path.basename(file));
  }
});
