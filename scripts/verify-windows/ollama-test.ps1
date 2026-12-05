# Real Ollama on Windows with the installed CortexChat desktop app.
# Expects: Ollama extracted to %LOCALAPPDATA%\Programs\Ollama (the standard
# folder the app looks in), the model already pulled, Ollama NOT running.
# Runs on a throw-away GitHub Actions Windows runner only.
param(
  [Parameter(Mandatory)] [string]$Installer,
  [Parameter(Mandatory)] [string]$Model,
  [Parameter(Mandatory)] [string]$OutDir,
  [string]$RepoRoot = (Get-Location).Path
)
. (Join-Path $PSScriptRoot 'common.ps1')
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$ollamaExe = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
$settingsFile = Join-Path $DataDir 'desktop-settings.json'
$ledgerFile = Join-Path $DataDir 'services.json'

function Ollama-Up { try { [bool](Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/version' -TimeoutSec 3) } catch { $false } }
function Start-OurOllama { Start-Process -FilePath $ollamaExe -ArgumentList 'serve' -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $OutDir "ollama-serve-$(Get-Random).log") }
function Ollama-Pids { @(Get-Process -Name 'ollama' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) }
function Set-Manage([bool]$On) {
  $s = if (Test-Path $settingsFile) { Get-Content $settingsFile -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
  $s | Add-Member -NotePropertyName manageOllama -NotePropertyValue $On -Force
  $s | ConvertTo-Json | Set-Content -Encoding utf8 $settingsFile
}
function App-Health($App) { Invoke-RestMethod -Uri "http://127.0.0.1:$($App.port)/api/health" -TimeoutSec 10 }

try {
  Check 'Ollama binary present in the standard folder' (Test-Path $ollamaExe) ''
  Check 'Ollama not running before the test' (-not (Ollama-Up)) ''
  $code = Invoke-Installer $Installer @('/S')
  Check 'CortexChat silent install' ($code -eq 0) "exit $code"
  $exe = Get-AppExe

  # ---------- A. Ollama already running (started by someone else) ----------
  $theirs = Start-OurOllama
  Check 'external Ollama started for the test' (Wait-Until { Ollama-Up } 60) "pid $($theirs.Id)"
  $app = Start-App $exe 240
  Check 'A: app starts with an already-running Ollama' $app.ready "port $($app.port)"
  if ($app.ready) {
    $h = App-Health $app
    Check 'A: app sees Ollama' ("$($h.ollama)" -match '^reachable') "$($h.ollama)"
    $l = Get-Content $ledgerFile -Raw | ConvertFrom-Json
    Check 'A: app did not claim the Ollama it did not start' (-not $l.ollama) ''
    $models = Invoke-RestMethod -Uri "http://127.0.0.1:$($app.port)/api/models" -TimeoutSec 30
    Check 'A: installed model discovered by the app' ((($models | ConvertTo-Json -Depth 8) -match [regex]::Escape($Model))) ''
    # Real local model through the real installed app: health, models, memory, document round trip, chat with citations.
    $report = Join-Path $OutDir 'verify-runtime-report.json'
    & node (Join-Path $RepoRoot 'scripts\verify-runtime.mjs') --model $Model --app "http://127.0.0.1:$($app.port)" --documents --out $report 2>&1 | Tee-Object -FilePath (Join-Path $OutDir 'verify-runtime-console.txt')
    $vr = $LASTEXITCODE
    Check 'A: verify-runtime (real Ollama, streaming, cancellation, app round trip)' ($vr -eq 0) "exit $vr"
  }
  Check 'A: app closes' (Stop-AppGracefully $app) ''
  Check 'A: Ollama it did not start is still running after exit' ([bool](Get-Process -Id $theirs.Id -ErrorAction SilentlyContinue) -and (Ollama-Up)) ''
  Stop-Process -Id $theirs.Id -Force -ErrorAction SilentlyContinue
  Get-Process -Name 'ollama*' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:LOCALAPPDATA\Programs\Ollama*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Check 'test stopped its own Ollama' (Wait-Until { -not (Ollama-Up) } 30) ''

  # ---------- B. Ollama installed but stopped; the app starts and owns it ----------
  Set-Manage $true
  $app = Start-App $exe 240
  Check 'B: app starts when Ollama is stopped' $app.ready "port $($app.port)"
  $started = Wait-Until { Ollama-Up } 90
  Check 'B: app started Ollama' $started ''
  $l = Get-Content $ledgerFile -Raw | ConvertFrom-Json
  Check 'B: app recorded ownership of the Ollama it started' ([bool]$l.ollama) ''
  if ($app.ready -and $started) {
    $h = Wait-Until { "$((App-Health $app).ollama)" -match '^reachable' } 60
    Check 'B: app sees the Ollama it started' $h ''
  }
  Check 'B: app closes' (Stop-AppGracefully $app) ''
  Check 'B: app stopped the Ollama it started' (Wait-Until { -not (Ollama-Up) } 60) ''

  # ---------- C. management off, Ollama down, then recovery ----------
  Set-Manage $false
  $app = Start-App $exe 240
  Check 'C: app starts with Ollama down and management off' $app.ready ''
  Check 'C: app did not start Ollama' (-not (Ollama-Up)) ''
  if ($app.ready) {
    $h = App-Health $app
    Check 'C: health reports Ollama unreachable (no crash)' ("$($h.ollama)" -notmatch '^reachable') "$($h.ollama)"
    $chat = try { Invoke-WebRequest -Method Post -Uri "http://127.0.0.1:$($app.port)/api/chat" -ContentType 'application/json' -Body '{"message":"hello"}' -TimeoutSec 60 -SkipHttpErrorCheck } catch { $null }
    Check 'C: chat with no runtime fails with a handled error' ($chat -and ($chat.StatusCode -ge 400 -or $chat.Content -match 'error')) "HTTP $($chat.StatusCode)"
    $theirs = Start-OurOllama
    Wait-Until { Ollama-Up } 60 | Out-Null
    Check 'C: app recovers when Ollama comes back' (Wait-Until { "$((App-Health $app).ollama)" -match '^reachable' } 60) ''
  }
  Check 'C: app closes' (Stop-AppGracefully $app) ''
  Check 'C: Ollama it did not start is still running' ($theirs -and [bool](Get-Process -Id $theirs.Id -ErrorAction SilentlyContinue)) ''
} catch {
  Check 'script completed without an unexpected error' $false "$($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)"
} finally {
  Get-Process -Name 'ollama*' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Copy-Item (Join-Path $DataDir 'logs') (Join-Path $OutDir 'app-logs') -Recurse -ErrorAction SilentlyContinue
}
$failed = Save-Results (Join-Path $OutDir 'ollama-results.json') 'Real Ollama with the installed app'
exit ([int]($failed -gt 0))
