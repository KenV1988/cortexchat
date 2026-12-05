# CortexChat installation check for a computer you use every day.
#
# Start it with check-cortexchat.bat (double-click), or:
#   powershell -NoProfile -ExecutionPolicy Bypass -File check-cortexchat.ps1
#
# What it does
#   1. Finds the installed CortexChat (or -ExePath).
#   2. Creates an EMPTY temporary profile folder and runs every check in it.
#      Your own conversations, memories, documents, settings and keys are
#      never opened. Your own CortexChat may stay open while this runs.
#   3. Runs the built-in self-test twice (window, menu, tray, backend health,
#      Windows secure storage written in one start and read in the next).
#   4. Starts CortexChat normally in the temporary profile and measures
#      start-up time, memory and processor use while idle.
#   5. Runs the real-runtime checks through the running application: Ollama,
#      installed models, a reply, streaming, cancellation, embeddings,
#      a document round trip with OCR when available, a memory command and
#      recall, a project, a Word and an Excel file. Each item it creates is
#      deleted again; all of it lives in the temporary profile anyway.
#   6. Runs the diagnostics script against it (hardware, graphics card,
#      Ollama processes, secure-storage key names, console windows).
#   7. Closes CortexChat the normal way and measures how long it takes and
#      whether its port is released. If Ollama was already running before,
#      it must still be running afterwards.
#   8. Deletes the temporary profile and writes two reports:
#      cortexchat-check.txt (for you) and cortexchat-check.json (to share).
#
# What it never does: install, upgrade or uninstall anything; delete or
# change your CortexChat data; download a model; change a Windows setting;
# ask for administrator rights; stop a process it did not start itself.
#
# The reports contain no user name, computer name, file paths, keys,
# passwords or conversation text.
#
# Windows PowerShell 5.1 or PowerShell 7. This file is ASCII on purpose.

[CmdletBinding()]
param(
  [string]$ExePath = '',
  [string]$OutDir = '',
  [string]$OllamaUrl = 'http://127.0.0.1:11434',
  [switch]$SkipRuntime,
  [switch]$SkipDiagnostics,
  [switch]$KeepProfile,
  [int]$StartTimeoutSec = 180
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Lines = New-Object System.Collections.Generic.List[string]
$Report = [ordered]@{ tool = 'check-cortexchat'; format = 1; startedAt = (Get-Date).ToUniversalTime().ToString('o'); steps = [ordered]@{} }
$Failures = New-Object System.Collections.Generic.List[string]

function Say([string]$text) { $Lines.Add($text) | Out-Null; Write-Host $text }
function Step([string]$text) { Say ''; Say ('== ' + $text) }
function Fail([string]$what) { $Failures.Add($what) | Out-Null; Say ('   PROBLEM: ' + $what) }

# Removes anything that looks like a path, user or computer name from free text.
function Clean([string]$text) {
  if ($null -eq $text) { return $null }
  $t = $text
  foreach ($v in @($env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA, $env:TEMP, $env:USERNAME, $env:COMPUTERNAME)) {
    if ($v -and $v.Length -ge 3) { $t = $t.Replace($v, '<hidden>') }
  }
  $t = [regex]::Replace($t, '[A-Za-z]:\\[^\s"'']*', '<path>')
  return $t
}

# ---------- locate the application ----------
Step 'Finding CortexChat'
$candidates = @()
if ($ExePath) { $candidates += $ExePath }
# Installed copy of this script: <install>\resources\tools\check-cortexchat.ps1
$candidates += (Join-Path $PSScriptRoot '..\..\CortexChat.exe')
if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\CortexChat\CortexChat.exe') }
try {
  $keys = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue
  foreach ($k in $keys) {
    $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
    if ($p.DisplayName -like 'CortexChat*' -and $p.InstallLocation) { $candidates += (Join-Path $p.InstallLocation 'CortexChat.exe') }
  }
} catch { }
$Exe = $null
foreach ($c in $candidates) { if ($c -and (Test-Path -LiteralPath $c)) { $Exe = (Resolve-Path -LiteralPath $c).Path; break } }
if (-not $Exe) {
  Say 'CortexChat.exe was not found. Install CortexChat first, or start this script with -ExePath <path to CortexChat.exe>.'
  exit 2
}
$InstallDir = Split-Path $Exe -Parent
$version = (Get-Item -LiteralPath $Exe).VersionInfo.ProductVersion
$sig = Get-AuthenticodeSignature -LiteralPath $Exe
$Report.app = [ordered]@{ version = $version; signed = ($sig.Status -eq 'Valid') }
Say ('   CortexChat ' + $version + ($(if ($sig.Status -eq 'Valid') { ', signed' } else { ', not code-signed (expected for a development build)' })))
$os = Get-CimInstance Win32_OperatingSystem
$Report.os = [ordered]@{ caption = $os.Caption; build = $os.BuildNumber; arch = $env:PROCESSOR_ARCHITECTURE }

if (-not $OutDir) { $OutDir = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CortexChat-check' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# ---------- temporary profile ----------
$TempProfile = Join-Path ([IO.Path]::GetTempPath()) ('cortexchat-check-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
New-Item -ItemType Directory -Path $TempProfile | Out-Null
$ProfileArg = '--cortexchat-profile=' + $TempProfile

function Get-OllamaUp {
  try { $null = Invoke-WebRequest -UseBasicParsing -Uri ($OllamaUrl.TrimEnd('/') + '/api/version') -TimeoutSec 3; return $true } catch { return $false }
}
function Get-Tree([int]$rootPid) {
  $all = Get-CimInstance Win32_Process
  $ids = New-Object System.Collections.Generic.List[int]
  $ids.Add($rootPid) | Out-Null
  $grew = $true
  while ($grew) {
    $grew = $false
    foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)) { $ids.Add([int]$p.ProcessId) | Out-Null; $grew = $true } }
  }
  return $ids
}
$ollamaBefore = Get-OllamaUp
$Report.ollamaRunningBefore = $ollamaBefore
Say ('   Ollama before the check: ' + $(if ($ollamaBefore) { 'running' } else { 'not running' }))

try {
  # ---------- self-test, two starts ----------
  Step 'Self-test (window, menu, tray, backend, secure storage)'
  foreach ($phase in @('write', 'read')) {
    $file = Join-Path $TempProfile ('selftest-' + $phase + '.json')
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $Exe -ArgumentList @($ProfileArg, ('--cortexchat-selftest=' + $file), ('--cortexchat-selftest-phase=' + $phase)) -PassThru
    if (-not $p.WaitForExit($StartTimeoutSec * 1000)) { Fail ('self-test (' + $phase + ') did not finish in ' + $StartTimeoutSec + ' s'); continue }
    $sw.Stop()
    if (-not (Test-Path -LiteralPath $file)) { Fail ('self-test (' + $phase + ') wrote no result'); continue }
    $r = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    $Report.steps[('selftest_' + $phase)] = [ordered]@{
      ok = [bool]$r.ok; seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
      windowVisible = $r.window.visible; contextIsolation = $r.window.contextIsolation; rendererSandbox = $r.window.sandbox
      menu = @($r.menu).Count; tray = $r.tray.created; backend = $r.backend.status; database = $r.backend.database
      secureStorage = $r.secrets.backend; warnings = $r.warnings; error = (Clean $r.error)
    }
    if ($r.ok) { Say ('   ' + $phase + ': passed in ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + ' s (secure storage: ' + $r.secrets.backend + ')') }
    else { Fail ('self-test (' + $phase + ') failed' + $(if ($r.error) { ': ' + (Clean $r.error) } else { '' })) }
  }

  # ---------- normal start ----------
  Step 'Normal start in the temporary profile'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $app = Start-Process -FilePath $Exe -ArgumentList @($ProfileArg) -PassThru
  $port = $null; $ready = $false
  while ($sw.Elapsed.TotalSeconds -lt $StartTimeoutSec -and -not $app.HasExited) {
    Start-Sleep -Milliseconds 500
    $ledger = Join-Path $TempProfile 'services.json'
    if (-not $port -and (Test-Path -LiteralPath $ledger)) {
      try { $port = (Get-Content -LiteralPath $ledger -Raw | ConvertFrom-Json).backend.port } catch { }
    }
    if ($port) {
      try { $h = Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:' + $port + '/api/health') -TimeoutSec 3; if ($h.StatusCode -eq 200) { $ready = $true; break } } catch { }
    }
  }
  $startSec = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  $Report.steps.start = [ordered]@{ ready = $ready; seconds = $startSec; port = $port }
  if (-not $ready) { Fail ('the application did not become ready in ' + $StartTimeoutSec + ' s') }
  else {
    Say ('   ready after ' + $startSec + ' s on port ' + $port)
    $AppUrl = 'http://127.0.0.1:' + $port

    # idle resources
    Start-Sleep -Seconds 20
    $tree = Get-Tree $app.Id
    $procs = @(Get-Process -Id $tree -ErrorAction SilentlyContinue)
    $cpu1 = ($procs | Measure-Object -Property CPU -Sum).Sum
    Start-Sleep -Seconds 10
    $procs2 = @(Get-Process -Id $tree -ErrorAction SilentlyContinue)
    $cpu2 = ($procs2 | Measure-Object -Property CPU -Sum).Sum
    $cores = [Environment]::ProcessorCount
    $idleCpu = [math]::Round((($cpu2 - $cpu1) / 10) / $cores * 100, 1)
    $mem = [math]::Round((($procs2 | Measure-Object -Property WorkingSet64 -Sum).Sum) / 1MB)
    $names = ($procs2 | Group-Object ProcessName | ForEach-Object { $_.Name + ' x' + $_.Count }) -join ', '
    $Report.steps.idle = [ordered]@{ processes = $procs2.Count; workingSetMb = $mem; cpuPercentOfAllCores = $idleCpu; kinds = $names }
    Say ('   idle: ' + $procs2.Count + ' processes, ' + $mem + ' MB, ' + $idleCpu + ' % processor (of all cores, 10 s sample)')

    # real-runtime checks through the app (Electron runs the script as Node)
    if (-not $SkipRuntime) {
      Step 'Real-runtime checks through the running application'
      $vr = @((Join-Path $PSScriptRoot 'verify-runtime.mjs'), (Join-Path $PSScriptRoot '..\..\scripts\verify-runtime.mjs')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
      if (-not $vr) { Fail 'verify-runtime.mjs was not found next to this script' }
      elseif (-not (Get-OllamaUp)) { Say '   Ollama is not answering; model checks skipped (install or start Ollama, then run this again).'; $Report.steps.runtime = [ordered]@{ skipped = 'ollama-not-running' } }
      else {
        $vrOut = Join-Path $TempProfile 'verify-runtime.json'
        $env:ELECTRON_RUN_AS_NODE = '1'
        try {
          & $Exe $vr --ollama $OllamaUrl --app $AppUrl --documents --memory --projects --artifacts --out $vrOut 2>&1 | ForEach-Object { Say ('   ' + (Clean ([string]$_))) }
          $code = $LASTEXITCODE
        } finally { Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
        $Report.steps.runtime = [ordered]@{ exitCode = $code }
        if (Test-Path -LiteralPath $vrOut) {
          $Report.steps.runtime.report = Get-Content -LiteralPath $vrOut -Raw | ConvertFrom-Json
          Copy-Item -LiteralPath $vrOut -Destination (Join-Path $OutDir 'cortexchat-verify-report.json') -Force
        }
        if ($code -ne 0) { Fail 'one or more real-runtime checks failed (see above)' }
      }
    }

    # diagnostics against the running app
    if (-not $SkipDiagnostics) {
      Step 'Diagnostics'
      $diag = @((Join-Path $PSScriptRoot 'cortexchat-diagnostics.ps1')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
      if (-not $diag) { Say '   cortexchat-diagnostics.ps1 not found; skipped.' }
      else {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $diag -AppUrl $AppUrl -OllamaUrl $OllamaUrl -SkipBenchmark -OutDir $OutDir | Out-Null
        $Report.steps.diagnostics = [ordered]@{ exitCode = $LASTEXITCODE; files = @('cortexchat-diagnostics.txt', 'cortexchat-diagnostics.json') }
        Say ('   written: cortexchat-diagnostics.txt and .json (exit code ' + $LASTEXITCODE + ')')
      }
    }

    # ---------- shutdown ----------
    Step 'Closing the application the normal way'
    $tree = Get-Tree $app.Id
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $null = $app.CloseMainWindow()
    $exited = $app.WaitForExit(60000)
    $closeSec = [math]::Round($sw.Elapsed.TotalSeconds, 1)
    Start-Sleep -Seconds 2
    $left = @(Get-Process -Id $tree -ErrorAction SilentlyContinue)
    $portFree = $true
    try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', [int]$port); $c.Close(); $portFree = $false } catch { $portFree = $true }
    $ollamaAfter = Get-OllamaUp
    $Report.steps.shutdown = [ordered]@{ exited = $exited; seconds = $closeSec; processesLeft = $left.Count; portReleased = $portFree; ollamaRunningAfter = $ollamaAfter }
    if (-not $exited) { Fail 'the application did not close within 60 s' }
    if ($left.Count -gt 0) { Fail ($left.Count.ToString() + ' process(es) it started were still running') }
    if (-not $portFree) { Fail 'its port was still in use after closing' }
    if ($ollamaBefore -and -not $ollamaAfter) { Fail 'Ollama was running before the check and is not running after it' }
    Say ('   closed in ' + $closeSec + ' s; processes left: ' + $left.Count + '; port released: ' + $portFree + '; Ollama running after: ' + $ollamaAfter)
    # Only processes this script started itself, and only if they did not end on their own.
    foreach ($p in $left) { try { Stop-Process -Id $p.Id -ErrorAction SilentlyContinue } catch { } }
  }
} catch {
  Fail ('the check stopped: ' + (Clean $_.Exception.Message))
} finally {
  if ($KeepProfile) { Say ''; Say ('Temporary profile kept: ' + $TempProfile) }
  else { Remove-Item -LiteralPath $TempProfile -Recurse -Force -ErrorAction SilentlyContinue }
}

# ---------- reports ----------
$Report.finishedAt = (Get-Date).ToUniversalTime().ToString('o')
$Report.problems = @($Failures | ForEach-Object { Clean $_ })
$Report.result = $(if ($Failures.Count -eq 0) { 'passed' } else { 'problems found' })
Step ('Result: ' + $Report.result)
if ($Failures.Count -gt 0) { foreach ($f in $Failures) { Say (' - ' + $f) } }
Say 'Not checked by this script (needs a person): installer screens, SmartScreen, dialogs, drag and drop, clipboard, sleep and wake, upgrade, uninstall.'
$txt = Join-Path $OutDir 'cortexchat-check.txt'
$json = Join-Path $OutDir 'cortexchat-check.json'
[IO.File]::WriteAllText($txt, (($Lines | ForEach-Object { Clean $_ }) -join "`r`n"))
[IO.File]::WriteAllText($json, ($Report | ConvertTo-Json -Depth 12))
Write-Host ''
Write-Host ('Reports: ' + $OutDir)
if ($Failures.Count -eq 0) { exit 0 } else { exit 1 }
