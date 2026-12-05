# Shared helpers for the Windows verification scripts run on a GitHub
# Actions Windows runner (.github/workflows/windows-desktop.yml).
# These scripts install, start and remove CortexChat on a throw-away runner.
# Do not run them on a computer you use: they uninstall CortexChat.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# These scripts install, upgrade and UNINSTALL CortexChat and stop Ollama.
# They refuse to run anywhere but a disposable GitHub-hosted runner.
# On your own PC use installers\windows\check-cortexchat.bat instead.
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  Write-Host 'Refusing to run: these checks uninstall CortexChat and are meant for a throw-away GitHub Actions runner only.'
  Write-Host 'On your own computer use installers\windows\check-cortexchat.bat, which changes nothing.'
  exit 2
}

$script:Results = [ordered]@{}

function Check([string]$Name, [bool]$Ok, [string]$Note = '') {
  $script:Results[$Name] = [ordered]@{ ok = $Ok; note = $Note }
  $mark = if ($Ok) { 'PASS' } else { 'FAIL' }
  Write-Host "$mark  $Name  $Note"
}

function Skip([string]$Name, [string]$Note) {
  $script:Results[$Name] = [ordered]@{ ok = $null; note = "skipped: $Note" }
  Write-Host "SKIP  $Name  $Note"
}

function Save-Results([string]$File, [string]$Title) {
  $script:Results | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 $File
  $failed = @($script:Results.Keys | Where-Object { $script:Results[$_].ok -eq $false })
  $passed = @($script:Results.Keys | Where-Object { $script:Results[$_].ok -eq $true })
  $md = @("## $Title", '', '| Check | Result | Note |', '|---|---|---|')
  foreach ($k in $script:Results.Keys) {
    $r = $script:Results[$k]
    $res = if ($r.ok -eq $true) { 'pass' } elseif ($r.ok -eq $false) { '**FAIL**' } else { 'skip' }
    $md += "| $k | $res | $($r.note -replace '\|', '/') |"
  }
  if ($env:GITHUB_STEP_SUMMARY) { $md -join "`n" | Add-Content -Encoding utf8 $env:GITHUB_STEP_SUMMARY }
  # Annotations can be read back through the check-runs API.
  Write-Host "::notice title=$Title::$($passed.Count) passed, $($failed.Count) failed. Failed: $($failed -join '; ')"
  foreach ($k in $failed) { Write-Host "::error title=$Title::$k -- $($script:Results[$k].note)" }
  return $failed.Count
}

function Get-CortexInstall {
  $keys = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue
  foreach ($k in $keys) {
    $p = Get-ItemProperty $k.PSPath
    if ($p.DisplayName -like 'CortexChat*') { return $p }
  }
  return $null
}

function Invoke-Installer([string]$Exe, [string[]]$Arguments) {
  $p = Start-Process -FilePath $Exe -ArgumentList $Arguments -Wait -PassThru
  return $p.ExitCode
}

function Get-AppExe {
  $i = Get-CortexInstall
  if (-not $i) { return $null }
  $dir = $i.InstallLocation
  if (-not $dir) { $dir = Split-Path ($i.DisplayIcon -replace ',\d+$', '' -replace '"', '') }
  return Join-Path $dir 'CortexChat.exe'
}

$script:DataDir = Join-Path $env:APPDATA 'CortexChat'

function Wait-Until([scriptblock]$Condition, [int]$Seconds = 120) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try { if (& $Condition) { return $true } } catch { }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

# Runs the installed application in self-test mode and returns the parsed result.
function Invoke-Selftest([string]$Exe, [string]$Phase, [string]$OutFile, [int]$Seconds = 300) {
  if (Test-Path $OutFile) { Remove-Item $OutFile }
  $p = Start-Process -FilePath $Exe -ArgumentList @("--cortexchat-selftest=$OutFile", "--cortexchat-selftest-phase=$Phase") -PassThru
  if (-not $p.WaitForExit($Seconds * 1000)) { return [pscustomobject]@{ ok = $false; error = "did not exit within $Seconds s"; timedOut = $true; process = $p } }
  if (-not (Test-Path $OutFile)) { return [pscustomobject]@{ ok = $false; error = "no result file (exit code $($p.ExitCode))" } }
  return Get-Content $OutFile -Raw | ConvertFrom-Json
}

# Starts the application normally and waits for its backend; returns @{ process; port }.
function Start-App([string]$Exe, [int]$Seconds = 180) {
  $ledgerFile = Join-Path $script:DataDir 'services.json'
  $p = Start-Process -FilePath $Exe -PassThru
  $port = $null
  $ok = Wait-Until {
    $l = Get-Content $ledgerFile -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($l.backend -and $l.backend.port) {
      $script:__port = [int]$l.backend.port
      $h = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:__port)/api/health" -TimeoutSec 5
      return [bool]$h
    }
    return $false
  } $Seconds
  if ($ok) { $port = $script:__port }
  return [pscustomobject]@{ process = $p; port = $port; ready = $ok }
}

# Closes the main window the way a user does and waits for every CortexChat process to end.
function Stop-AppGracefully($App, [int]$Seconds = 60) {
  $main = Get-Process -Id $App.process.Id -ErrorAction SilentlyContinue
  if ($main) { $null = $main.CloseMainWindow() }
  return Wait-Until { -not (Get-Process -Name 'CortexChat' -ErrorAction SilentlyContinue) } $Seconds
}

function Test-PortFree([int]$Port) {
  return -not (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}
