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
#   3. Runs the built-in self-test twice (window, renderer sandbox, menu, tray,
#      backend health, Windows secure storage written in one start and read
#      back in the next, then removed).
#   4. Starts CortexChat normally in the temporary profile and measures
#      start-up time, memory and processor use while idle.
#   5. Runs the real-runtime checks through the running application: Ollama,
#      installed models (cold and warm start, speed, memory and graphics
#      memory, reasoning and tool-call cost), streaming, cancellation,
#      embeddings, a document round trip, memory, a project, a Word and an
#      Excel file, one small read-only agent task, and the first half of the
#      memory evaluation (save, recall, update, delete, project isolation).
#   6. Runs the diagnostics script (hardware, graphics card, Ollama processes).
#   7. Closes CortexChat the normal way: time, port released, Ollama left as
#      it was.
#   8. Starts it again in the same temporary profile and runs the second half
#      of the memory evaluation (what survives a restart), then closes it.
#   9. Deletes the temporary profile and writes two reports:
#      cortexchat-check.txt (for you) and cortexchat-check.json (to share).
#
# Every result is PASS, FAIL, SKIPPED (not asked for or not applicable) or
# UNAVAILABLE (cannot be checked on this computer, with the reason).
#
# What it never does: install, upgrade or uninstall anything; delete or
# change your CortexChat data; download a model; change a Windows setting;
# ask for administrator rights; stop Ollama or any process it did not start
# itself; unload a model that was already loaded by another program.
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
  [string]$Model = '',
  [switch]$SkipRuntime,
  [switch]$SkipDiagnostics,
  [switch]$KeepProfile,
  [int]$StartTimeoutSec = 180
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Lines = New-Object System.Collections.Generic.List[string]
$Checks = New-Object System.Collections.Generic.List[object]
$Report = [ordered]@{ tool = 'check-cortexchat'; format = 2; startedAt = (Get-Date).ToUniversalTime().ToString('o'); measurements = [ordered]@{} }

function Say([string]$text) { $Lines.Add($text) | Out-Null; Write-Host $text }
function Step([string]$text) { Say ''; Say ('== ' + $text) }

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

# One result. Status: PASS, FAIL, SKIPPED or UNAVAILABLE; the reason says why.
function Check([string]$area, [string]$name, [string]$status, [string]$reason = '', [switch]$Quiet) {
  $Checks.Add([ordered]@{ area = $area; name = $name; status = $status; reason = (Clean $reason) }) | Out-Null
  if (-not $Quiet) { Say ('   [' + $status + '] ' + $name + $(if ($reason) { ' - ' + (Clean $reason) } else { '' })) }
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
$EvalState = Join-Path $TempProfile 'memory-eval-state.json'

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
function Find-Script([string]$name) {
  @((Join-Path $PSScriptRoot $name), (Join-Path $PSScriptRoot ('..\..\scripts\' + $name))) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}

# Starts the app in the temporary profile; returns @{ proc; port; ready; seconds }.
function Start-App {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $proc = Start-Process -FilePath $Exe -ArgumentList @($ProfileArg) -PassThru
  $port = $null; $ready = $false
  $ledger = Join-Path $TempProfile 'services.json'
  while ($sw.Elapsed.TotalSeconds -lt $StartTimeoutSec -and -not $proc.HasExited) {
    Start-Sleep -Milliseconds 500
    if (Test-Path -LiteralPath $ledger) {
      try { $port = (Get-Content -LiteralPath $ledger -Raw | ConvertFrom-Json).backend.port } catch { }
    }
    if ($port) {
      try { $h = Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:' + $port + '/api/health') -TimeoutSec 3; if ($h.StatusCode -eq 200) { $ready = $true; break } } catch { }
    }
  }
  return @{ proc = $proc; port = $port; ready = $ready; seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1) }
}

# Closes the app the normal way and checks what it leaves behind.
function Close-App($started, [string]$label) {
  $tree = Get-Tree $started.proc.Id
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $null = $started.proc.CloseMainWindow()
  $exited = $started.proc.WaitForExit(60000)
  $closeSec = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  Start-Sleep -Seconds 2
  $left = @(Get-Process -Id $tree -ErrorAction SilentlyContinue)
  $portFree = $true
  try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', [int]$started.port); $c.Close(); $portFree = $false } catch { $portFree = $true }
  $ollamaAfter = Get-OllamaUp
  $Report.measurements[('shutdown' + $label)] = [ordered]@{ seconds = $closeSec; processesLeft = $left.Count; portReleased = $portFree; ollamaRunningAfter = $ollamaAfter }
  Check 'lifecycle' ('closes the normal way' + $label) $(if ($exited) { 'PASS' } else { 'FAIL' }) $(if ($exited) { 'in ' + $closeSec + ' s' } else { 'did not close within 60 s' })
  Check 'lifecycle' ('no processes left behind' + $label) $(if ($left.Count -eq 0) { 'PASS' } else { 'FAIL' }) ($left.Count.ToString() + ' left')
  Check 'lifecycle' ('port released' + $label) $(if ($portFree) { 'PASS' } else { 'FAIL' })
  if ($ollamaBefore) { Check 'lifecycle' ('Ollama started by another program is still running' + $label) $(if ($ollamaAfter) { 'PASS' } else { 'FAIL' }) }
  # Only processes this script started itself, and only if they did not end on their own.
  foreach ($p in $left) { try { Stop-Process -Id $p.Id -ErrorAction SilentlyContinue } catch { } }
}

# Runs verify-runtime.mjs with Electron as Node; adds its results to the checks.
function Invoke-Verify([string]$appUrl, [string[]]$extra, [string]$outName) {
  $vr = Find-Script 'verify-runtime.mjs'
  if (-not $vr) { Check 'runtime' 'verify-runtime.mjs present' 'FAIL' 'not found next to this script'; return }
  $vrOut = Join-Path $TempProfile $outName
  $env:ELECTRON_RUN_AS_NODE = '1'
  try {
    $argsList = @($vr, '--ollama', $OllamaUrl, '--app', $appUrl, '--out', $vrOut) + $extra
    & $Exe @argsList 2>&1 | ForEach-Object { Say ('   ' + (Clean ([string]$_))) }
  } finally { Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
  if (-not (Test-Path -LiteralPath $vrOut)) { Check 'runtime' 'real-runtime report written' 'FAIL' 'no report'; return }
  $r = Get-Content -LiteralPath $vrOut -Raw | ConvertFrom-Json
  Copy-Item -LiteralPath $vrOut -Destination (Join-Path $OutDir ('cortexchat-' + $outName)) -Force
  $map = @{ pass = 'PASS'; fail = 'FAIL'; skip = 'SKIPPED'; unavailable = 'UNAVAILABLE' }
  $add = {
    param($area, $list)
    foreach ($c in @($list)) {
      if ($null -eq $c) { continue }
      $why = $(if ($c.note) { [string]$c.note } elseif ($c.error) { [string]$c.error } else { '' })
      if ($c.kind) { $why = '(' + $c.kind + ') ' + $why }
      Check $area ([string]$c.name) $map[[string]$c.status] $why -Quiet
    }
  }
  & $add 'runtime' $r.checks
  foreach ($m in @($r.models)) { if ($m) { & $add ('model ' + $m.name) $m.checks } }
  if ($r.app) {
    & $add 'app' $r.app.checks
    if ($r.app.memoryEvaluation) { & $add 'memory evaluation' $r.app.memoryEvaluation.checks }
  }
  if ($r.mock) { Check 'runtime' 'real model' 'FAIL' 'the runtime identified itself as the development mock; nothing here is evidence about a model' }
  return $r
}

$ollamaBefore = Get-OllamaUp
$Report.ollamaRunningBefore = $ollamaBefore
Say ('   Ollama before the check: ' + $(if ($ollamaBefore) { 'running' } else { 'not running' }))

try {
  # ---------- self-test, two starts ----------
  Step 'Self-test (window, menu, tray, backend, secure storage)'
  $results = @{}
  foreach ($phase in @('write', 'read')) {
    $file = Join-Path $TempProfile ('selftest-' + $phase + '.json')
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $Exe -ArgumentList @($ProfileArg, ('--cortexchat-selftest=' + $file), ('--cortexchat-selftest-phase=' + $phase)) -PassThru
    if (-not $p.WaitForExit($StartTimeoutSec * 1000)) { Check 'self-test' ('self-test (' + $phase + ')') 'FAIL' ('did not finish in ' + $StartTimeoutSec + ' s'); continue }
    $sw.Stop()
    if (-not (Test-Path -LiteralPath $file)) { Check 'self-test' ('self-test (' + $phase + ')') 'FAIL' 'wrote no result'; continue }
    $r = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    $results[$phase] = $r
    Check 'self-test' ('self-test (' + $phase + ')') $(if ($r.ok) { 'PASS' } else { 'FAIL' }) ('in ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + ' s' + $(if ($r.error) { '; ' + $r.error } else { '' }))
  }
  if ($results['write']) {
    $w = $results['write']
    Check 'security' 'window: context isolation on, renderer sandbox on, Node integration off' $(if ($w.window.contextIsolation -and $w.window.sandbox -and -not $w.window.nodeIntegration) { 'PASS' } else { 'FAIL' })
    Check 'self-test' 'backend health and database' $(if ($w.backend.status -eq 200 -and $w.backend.database -eq 'ok') { 'PASS' } else { 'FAIL' }) ('HTTP ' + $w.backend.status + ', database ' + $w.backend.database)
  }
  if ($results['read']) {
    $s = $results['read'].secrets
    $ok = $s.persistedAcrossRestart -and $s.removed
    Check 'security' 'secure credential storage (Windows DPAPI): written, read after restart, removed' $(if ($ok) { 'PASS' } else { 'FAIL' }) ('backend ' + $s.backend + $(if ($s.error) { '; ' + $s.error } else { '' }))
  }

  # ---------- normal start ----------
  Step 'Normal start in the temporary profile'
  $run = Start-App
  $Report.measurements.start = [ordered]@{ seconds = $run.seconds; ready = $run.ready }
  Check 'lifecycle' 'starts and answers /api/health' $(if ($run.ready) { 'PASS' } else { 'FAIL' }) $(if ($run.ready) { 'ready after ' + $run.seconds + ' s' } else { 'not ready in ' + $StartTimeoutSec + ' s' })
  if ($run.ready) {
    $AppUrl = 'http://127.0.0.1:' + $run.port

    # idle resources
    Start-Sleep -Seconds 20
    $tree = Get-Tree $run.proc.Id
    $procs = @(Get-Process -Id $tree -ErrorAction SilentlyContinue)
    $cpu1 = ($procs | Measure-Object -Property CPU -Sum).Sum
    Start-Sleep -Seconds 10
    $procs2 = @(Get-Process -Id $tree -ErrorAction SilentlyContinue)
    $cpu2 = ($procs2 | Measure-Object -Property CPU -Sum).Sum
    $cores = [Environment]::ProcessorCount
    $idleCpu = [math]::Round((($cpu2 - $cpu1) / 10) / $cores * 100, 1)
    $mem = [math]::Round((($procs2 | Measure-Object -Property WorkingSet64 -Sum).Sum) / 1MB)
    $Report.measurements.idle = [ordered]@{ processes = $procs2.Count; workingSetMb = $mem; cpuPercentOfAllCores = $idleCpu }
    Say ('   idle: ' + $procs2.Count + ' processes, ' + $mem + ' MB, ' + $idleCpu + ' % processor (of all cores, 10 s sample)')

    if ($SkipRuntime) { Check 'runtime' 'real-runtime checks' 'SKIPPED' 'started with -SkipRuntime' }
    elseif (-not (Get-OllamaUp)) { Check 'runtime' 'real-runtime checks' 'UNAVAILABLE' 'Ollama is not answering; install or start Ollama, then run this again' }
    else {
      Step 'Real-runtime checks and memory evaluation (first half) through the running application'
      $extra = @('--documents', '--memory', '--projects', '--artifacts', '--agent', '--memory-eval', 'write', '--state', $EvalState)
      if ($Model) { $extra += @('--model', $Model) }
      $vr = Invoke-Verify $AppUrl $extra 'verify-report.json'
      if ($vr) { $Report.models = $vr.models; $Report.recommendations = $vr.recommendations }
    }

    if ($SkipDiagnostics) { Check 'diagnostics' 'diagnostics report' 'SKIPPED' 'started with -SkipDiagnostics' }
    else {
      Step 'Diagnostics'
      $diag = Find-Script 'cortexchat-diagnostics.ps1'
      if (-not $diag) { Check 'diagnostics' 'diagnostics report' 'UNAVAILABLE' 'cortexchat-diagnostics.ps1 not found' }
      else {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $diag -AppUrl $AppUrl -OllamaUrl $OllamaUrl -SkipBenchmark -OutDir $OutDir | Out-Null
        Check 'diagnostics' 'diagnostics report written' $(if ($LASTEXITCODE -eq 0) { 'PASS' } else { 'FAIL' }) ('exit code ' + $LASTEXITCODE)
      }
    }

    Step 'Closing the application the normal way'
    Close-App $run ''

    # ---------- restart: what survives ----------
    if (Test-Path -LiteralPath $EvalState) {
      Step 'Restart in the same temporary profile and memory evaluation (second half)'
      $run2 = Start-App
      Check 'lifecycle' 'starts again with the same data' $(if ($run2.ready) { 'PASS' } else { 'FAIL' }) ('after ' + $run2.seconds + ' s')
      if ($run2.ready) {
        $null = Invoke-Verify ('http://127.0.0.1:' + $run2.port) @('--no-models', '--memory-eval', 'read', '--state', $EvalState) 'verify-report-after-restart.json'
        Close-App $run2 ' (after restart)'
      }
    } elseif (-not $SkipRuntime -and (Get-OllamaUp)) {
      Check 'memory evaluation' 'second half after restart' 'SKIPPED' 'the first half did not finish'
    }
  }
} catch {
  Check 'check' 'the check ran to the end' 'FAIL' ('stopped: ' + $_.Exception.Message)
} finally {
  if ($KeepProfile) { Say ''; Say ('Temporary profile kept: ' + $TempProfile) }
  else { Remove-Item -LiteralPath $TempProfile -Recurse -Force -ErrorAction SilentlyContinue }
}

# ---------- reports ----------
$counts = [ordered]@{ PASS = 0; FAIL = 0; SKIPPED = 0; UNAVAILABLE = 0 }
foreach ($c in $Checks) { if ($counts.Contains($c.status)) { $counts[$c.status]++ } }
$Report.finishedAt = (Get-Date).ToUniversalTime().ToString('o')
$Report.counts = $counts
$Report.checks = $Checks.ToArray()  # @($Checks) throws "Argument types do not match" in Windows PowerShell 5.1
$Report.result = $(if ($counts.FAIL -eq 0) { 'passed' } else { 'problems found' })

Step ('Summary: ' + $counts.PASS + ' PASS, ' + $counts.FAIL + ' FAIL, ' + $counts.SKIPPED + ' SKIPPED, ' + $counts.UNAVAILABLE + ' UNAVAILABLE')
foreach ($status in @('FAIL', 'UNAVAILABLE', 'SKIPPED', 'PASS')) {
  $group = @($Checks | Where-Object { $_.status -eq $status })
  if ($group.Count -eq 0) { continue }
  Say ''
  Say ($status + ':')
  foreach ($c in $group) { Say ('  - [' + $c.area + '] ' + $c.name + $(if ($c.reason) { ' - ' + $c.reason } else { '' })) }
}
if ($Report.recommendations) {
  Say ''
  Say 'Suggestions for this computer (from the measurements; nothing was changed):'
  foreach ($r in @($Report.recommendations)) { Say ('  - ' + $r.model + ': ' + $r.text) }
}
Say ''
Say 'Not checked by this script (needs a person): installer screens, SmartScreen, dialogs, drag and drop, clipboard, sleep and wake, upgrade, uninstall.'
$txt = Join-Path $OutDir 'cortexchat-check.txt'
$json = Join-Path $OutDir 'cortexchat-check.json'
[IO.File]::WriteAllText($txt, (($Lines | ForEach-Object { Clean $_ }) -join "`r`n"))
[IO.File]::WriteAllText($json, (Clean ($Report | ConvertTo-Json -Depth 14)))
Write-Host ''
Write-Host ('Reports: ' + $OutDir)
if ($counts.FAIL -eq 0) { exit 0 } else { exit 1 }
