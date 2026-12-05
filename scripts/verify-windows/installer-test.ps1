# Install -> self-test -> data -> upgrade -> self-test -> normal start/stop ->
# diagnostics -> uninstall -> reinstall without a desktop shortcut.
# Runs on a throw-away GitHub Actions Windows runner only.
param(
  [Parameter(Mandatory)] [string]$OldInstaller,
  [Parameter(Mandatory)] [string]$NewInstaller,
  [Parameter(Mandatory)] [string]$NewVersion,
  [Parameter(Mandatory)] [string]$OutDir,
  [string]$RepoRoot = (Get-Location).Path
)
. (Join-Path $PSScriptRoot 'common.ps1')
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CortexChat.lnk'
$startMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'

# A process that has nothing to do with CortexChat; it must survive every step.
$bystander = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile', '-Command', 'Start-Sleep -Seconds 3000' -WindowStyle Hidden -PassThru

try {
  # ---------- 1. fresh install of the older version ----------
  $code = Invoke-Installer $OldInstaller @('/S')
  $inst = Get-CortexInstall
  Check 'old version: silent install exit code 0' ($code -eq 0) "exit $code"
  Check 'old version: registered per-user (HKCU uninstall key)' ($null -ne $inst) "$($inst.DisplayName) $($inst.DisplayVersion)"
  $exe = Get-AppExe
  Check 'installed under the user profile (no admin location)' ($exe -and $exe.StartsWith($env:LOCALAPPDATA, 'OrdinalIgnoreCase')) ($exe -replace [regex]::Escape($env:USERPROFILE), '%USERPROFILE%')
  Check 'Start menu shortcut created' ([bool](Get-ChildItem $startMenuDir -Recurse -Filter 'CortexChat*.lnk' -ErrorAction SilentlyContinue)) ''
  Check 'desktop shortcut created by default (silent install)' (Test-Path $desktopLink) ''

  # ---------- 2. self-test of the installed old version (writes a test secret with DPAPI) ----------
  $st = Invoke-Selftest $exe 'write' (Join-Path $OutDir 'selftest-old-write.json')
  Copy-Item (Join-Path $OutDir 'selftest-old-write.json') (Join-Path $OutDir 'selftest-old-write.json.keep') -ErrorAction SilentlyContinue
  Check 'old version: self-test (window, page, menu, tray, backend, secrets)' ([bool]$st.ok) ($(if ($st.error) { $st.error } else { "backend $($st.backend.status), ollama $($st.ollama)" }))
  if ($st.backend -and $st.backend.port) {
    $freed = Wait-Until { Test-PortFree $st.backend.port } 30
    Check 'old version: backend port released after exit' $freed "port $($st.backend.port)"
    if ($st.backend.pid) { Check 'old version: backend process ended after exit' (-not (Get-Process -Id $st.backend.pid -ErrorAction SilentlyContinue)) '' }
  }
  Check 'unrelated process untouched after app exit' ([bool](Get-Process -Id $bystander.Id -ErrorAction SilentlyContinue)) ''

  # ---------- 3. user data created with the old version ----------
  $app = Start-App $exe
  Check 'old version: normal start, backend healthy' $app.ready "port $($app.port)"
  $convId = $null
  if ($app.ready) {
    $conv = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$($app.port)/api/conversations" -ContentType 'application/json' -Body '{}'
    $convId = $conv.id
    Check 'conversation created through the running app' ([bool]$convId) ''
  }
  $closed = Stop-AppGracefully $app
  Check 'old version: closing the window ends every CortexChat process' $closed ''
  Set-Content -Path (Join-Path $DataDir 'upgrade-marker.txt') -Value 'kept'
  $dbBefore = (Get-Item (Join-Path $DataDir 'cortexchat.sqlite') -ErrorAction SilentlyContinue).Length

  # ---------- 4. upgrade in place ----------
  $code = Invoke-Installer $NewInstaller @('/S')
  $inst = Get-CortexInstall
  Check 'upgrade: silent install exit code 0' ($code -eq 0) "exit $code"
  Check 'upgrade: registered version is the new one' ($inst.DisplayVersion -eq $NewVersion) "$($inst.DisplayVersion)"
  Check 'upgrade: single registration (no duplicate entry)' (@(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'CortexChat*' }).Count -eq 1) ''
  Check 'upgrade: user data folder kept' (Test-Path (Join-Path $DataDir 'upgrade-marker.txt')) ''
  Check 'upgrade: database kept' ($dbBefore -gt 0 -and (Test-Path (Join-Path $DataDir 'cortexchat.sqlite'))) "$dbBefore bytes before"
  Check 'upgrade: desktop shortcut kept' (Test-Path $desktopLink) ''
  $exe = Get-AppExe

  # ---------- 5. self-test of the new version; reads the secret written before the upgrade ----------
  $st = Invoke-Selftest $exe 'read' (Join-Path $OutDir 'selftest-new-read.json')
  Check 'new version: self-test (secret persisted across restart and upgrade, then removed)' ([bool]$st.ok) ($(if ($st.error) { $st.error } else { ($st.secrets | ConvertTo-Json -Compress) }))
  Check 'new version: reports the new version' ($st.version -eq $NewVersion) "$($st.version)"

  # ---------- 6. normal start of the new version ----------
  $app = Start-App $exe
  Check 'new version: normal start, backend healthy' $app.ready "port $($app.port)"
  if ($app.ready) {
    $list = Invoke-RestMethod -Uri "http://127.0.0.1:$($app.port)/api/conversations?view=all"
    Check 'upgrade: conversation from the old version still there' ([bool]($list | Where-Object { $_.id -eq $convId })) ''
    $listen = Get-NetTCPConnection -LocalPort $app.port -State Listen -ErrorAction SilentlyContinue
    Check 'backend listens on loopback only' ([bool]$listen -and -not ($listen | Where-Object { $_.LocalAddress -notin @('127.0.0.1', '::1') })) (($listen.LocalAddress | Select-Object -Unique) -join ',')
    # A second start must hand over to the running instance and exit.
    $second = Start-Process -FilePath $exe -PassThru
    Check 'second start exits (single instance)' ($second.WaitForExit(30000)) ''
    $procs = @(Get-Process -Name 'CortexChat' -ErrorAction SilentlyContinue)
    Check 'no console windows among CortexChat processes' (-not ($procs | Where-Object { $_.MainWindowTitle -match 'cmd|powershell|node' })) "$($procs.Count) processes"
    # A screenshot of the desktop for the record (the runner has a desktop session).
    try {
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      Start-Sleep -Seconds 5
      $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
      $bmp.Save((Join-Path $OutDir 'desktop-screenshot.png'))
    } catch { Write-Host "screenshot not taken: $($_.Exception.Message)" }

    # ---------- 7. diagnostics script against the installed app ----------
    $canary = 'sk-cc-diagnostics-canary-4b8e2f'
    Add-Content -Path (Join-Path $DataDir '.env') -Value "OPENAI_API_KEY=$canary"
    $diagOut = Join-Path $OutDir 'diagnostics'
    New-Item -ItemType Directory -Force -Path $diagOut | Out-Null
    $diag = Join-Path $RepoRoot 'installers\windows\cortexchat-diagnostics.ps1'
    $tokens = $null; $errors = $null
    [System.Management.Automation.Language.Parser]::ParseFile($diag, [ref]$tokens, [ref]$errors) | Out-Null
    Check 'diagnostics script parses' ($errors.Count -eq 0) (($errors | ForEach-Object { $_.Message }) -join '; ')
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $diag, '-SkipBenchmark', '-OutDir', $diagOut, '-AppUrl', "http://127.0.0.1:$($app.port)", '-ProcessTest') -Wait -PassThru -RedirectStandardOutput (Join-Path $OutDir 'diagnostics-console.txt') -RedirectStandardError (Join-Path $OutDir 'diagnostics-errors.txt')
    Check 'diagnostics script runs in Windows PowerShell 5.1 (exit 0)' ($p.ExitCode -eq 0) "exit $($p.ExitCode)"
    $all = (Get-ChildItem $OutDir -Recurse -File | Where-Object { $_.Extension -in '.txt', '.md', '.json' } | ForEach-Object { Get-Content $_.FullName -Raw }) -join "`n"
    Check 'no secret in diagnostics output' (-not $all.Contains($canary)) ''
    Check 'no user name in diagnostics output' (-not (Get-ChildItem $diagOut -File | Where-Object { (Get-Content $_.FullName -Raw) -match [regex]::Escape($env:USERNAME) })) ''
    Check 'no computer name in diagnostics output' (-not (Get-ChildItem $diagOut -File | Where-Object { (Get-Content $_.FullName -Raw) -match [regex]::Escape($env:COMPUTERNAME) })) ''
    (Get-Content (Join-Path $DataDir '.env')) | Where-Object { $_ -notmatch [regex]::Escape($canary) } | Set-Content (Join-Path $DataDir '.env')
  }
  Check 'new version: closing the window ends every CortexChat process' (Stop-AppGracefully $app) ''
  if ($app.port) { Check 'new version: backend port released' (Wait-Until { Test-PortFree $app.port } 30) '' }
  Check 'log files contain no test secret' (-not (Get-ChildItem (Join-Path $DataDir 'logs') -File -ErrorAction SilentlyContinue | Where-Object { (Get-Content $_.FullName -Raw) -match 'cc-selftest-canary|sk-cc-diagnostics-canary' })) ''

  # ---------- 8. uninstall keeps the user's data ----------
  $inst = Get-CortexInstall
  $un = ($inst.QuietUninstallString, $inst.UninstallString | Where-Object { $_ } | Select-Object -First 1)
  $unExe = if ($un -match '^"([^"]+)"') { $Matches[1] } else { ($un -split ' ')[0] }
  $code = Invoke-Installer $unExe @('/S')
  $gone = Wait-Until { -not (Get-CortexInstall) } 60
  Check 'uninstall: exit code 0 and registration removed' ($code -eq 0 -and $gone) "exit $code"
  Check 'uninstall: program files removed' (Wait-Until { -not (Test-Path $exe) } 60) ''
  Check 'uninstall: desktop shortcut removed' (-not (Test-Path $desktopLink)) ''
  Check 'uninstall: Start menu shortcut removed' (-not (Get-ChildItem $startMenuDir -Recurse -Filter 'CortexChat*.lnk' -ErrorAction SilentlyContinue)) ''
  Check 'uninstall: user data kept (database and marker)' ((Test-Path (Join-Path $DataDir 'cortexchat.sqlite')) -and (Test-Path (Join-Path $DataDir 'upgrade-marker.txt'))) ''

  # ---------- 9. reinstall without a desktop shortcut ----------
  $code = Invoke-Installer $NewInstaller @('/S', '--no-desktop-shortcut')
  Check 'reinstall with --no-desktop-shortcut: exit code 0' ($code -eq 0) "exit $code"
  Check 'reinstall with --no-desktop-shortcut: no desktop shortcut' (-not (Test-Path $desktopLink)) ''
  Check 'reinstall: earlier data still present' (Test-Path (Join-Path $DataDir 'upgrade-marker.txt')) ''
} catch {
  Check 'script completed without an unexpected error' $false "$($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)"
} finally {
  Check 'unrelated process still running at the end' ([bool](Get-Process -Id $bystander.Id -ErrorAction SilentlyContinue)) ''
  Stop-Process -Id $bystander.Id -ErrorAction SilentlyContinue
  Copy-Item (Join-Path $DataDir 'logs') (Join-Path $OutDir 'app-logs') -Recurse -ErrorAction SilentlyContinue
}
$failed = Save-Results (Join-Path $OutDir 'installer-results.json') 'Installer and desktop app'
exit ([int]($failed -gt 0))
