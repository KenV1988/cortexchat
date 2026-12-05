# cortexchat diagnostics and benchmark for Windows.
#
# Run (from the cortexchat folder, in PowerShell or cmd):
#   powershell -NoProfile -ExecutionPolicy Bypass -File installers\windows\cortexchat-diagnostics.ps1
#
# Options:
#   -SkipBenchmark        only detect; run no model
#   -Model name[,name]    benchmark these installed models (default: the smallest installed chat model)
#   -MaxModels 2          benchmark up to this many models, smallest first, one after another
#   -OutDir path          where the two report files are written (default: current folder)
#   -OllamaUrl / -AppUrl  defaults http://127.0.0.1:11434 and http://127.0.0.1:3000
#                         (the installed desktop application normally uses port 31700)
#   -Backup               also make one backup through the application and verify it
#                         (creates a backup file in the application's backup folder)
#   -ProcessTest          also start and end one harmless child process tree
#
# What it does NOT do: it needs no administrator rights, downloads nothing,
# changes no setting, and never runs two model calls at once. A model that
# would not fit in the memory that is free is not benchmarked at all.
#
# The reports contain hardware, Ollama and model facts only: no user name,
# computer name, file paths, API keys or conversation text.
#
# Written for Windows PowerShell 5.1 (the one built into Windows 10/11);
# also runs in PowerShell 7. This file is ASCII on purpose.

[CmdletBinding()]
param(
  [switch]$SkipBenchmark,
  [string[]]$Model = @(),
  [int]$MaxModels = 1,
  [string]$OutDir = (Get-Location).Path,
  [string]$OllamaUrl = 'http://127.0.0.1:11434',
  [string]$AppUrl = 'http://127.0.0.1:3000',
  [switch]$Backup,
  [switch]$ProcessTest
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$OllamaUrl = $OllamaUrl.TrimEnd('/')
$AppUrl = $AppUrl.TrimEnd('/')
$NumCtx = 4096
$Lines = New-Object System.Collections.Generic.List[string]
$Notes = New-Object System.Collections.Generic.List[string]

# Removes anything that looks like a path, user or computer name from free text. Error messages
# quote file paths ("Cannot find path 'C:\Users\<name>\...'"); same rule as check-cortexchat.ps1.
function Clean([string]$text) {
  if ($null -eq $text) { return $null }
  $t = $text
  foreach ($v in @($env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA, $env:TEMP, $env:USERNAME, $env:COMPUTERNAME)) {
    if ($v -and $v.Length -ge 3) { $t = $t.Replace($v, '<hidden>') }
  }
  $t = [regex]::Replace($t, '[A-Za-z]:\\[^\s"'']*', '<path>')
  return $t
}

function Say([string]$text) {
  $Lines.Add((Clean $text)) | Out-Null
  Write-Host $text
}

function Note([string]$text) {
  $Notes.Add((Clean $text)) | Out-Null
}

function ToMb($bytes) {
  if ($null -eq $bytes) { return $null }
  return [int][math]::Round([double]$bytes / 1MB)
}

function ToGbText($mb) {
  if ($null -eq $mb) { return 'unknown' }
  return ('{0:N1} GB' -f ([double]$mb / 1024))
}

function Try-Get([scriptblock]$block, [string]$what) {
  try { return & $block }
  catch {
    Note ("Could not read " + $what + ": " + $_.Exception.Message)
    return $null
  }
}

function Invoke-Json([string]$method, [string]$url, $body, [int]$timeoutSec) {
  $params = @{ Method = $method; Uri = $url; TimeoutSec = $timeoutSec; UseBasicParsing = $true }
  if ($null -ne $body) {
    $json = $body | ConvertTo-Json -Depth 10 -Compress
    $params['Body'] = [System.Text.Encoding]::UTF8.GetBytes($json)
    $params['ContentType'] = 'application/json'
  }
  return Invoke-RestMethod @params
}

if ($env:OS -ne 'Windows_NT') {
  Write-Host 'This script is for Windows. On Linux or macOS use: node scripts/verify-runtime.mjs'
  exit 2
}

# The request host must be this computer: the script is not a remote scanner.
foreach ($u in @($OllamaUrl, $AppUrl)) {
  $hostName = ([System.Uri]$u).Host
  if (@('127.0.0.1', 'localhost', '::1', '[::1]') -notcontains $hostName) {
    Write-Host ("Refusing to contact " + $hostName + ": this script only talks to this computer.")
    exit 2
  }
}

Say 'cortexchat diagnostics'
Say ('Date: ' + (Get-Date).ToString('yyyy-MM-dd HH:mm'))
Say ''

# ---------------------------------------------------------------- hardware
Say '== Hardware =='

$os = Try-Get { Get-CimInstance Win32_OperatingSystem } 'operating system'
$cpus = @(Try-Get { Get-CimInstance Win32_Processor } 'processor')
$video = @(Try-Get { Get-CimInstance Win32_VideoController } 'graphics adapters')

$osInfo = [ordered]@{
  name         = if ($os) { [string]$os.Caption } else { 'Windows' }
  version      = if ($os) { [string]$os.Version } else { [string][System.Environment]::OSVersion.Version }
  build        = if ($os) { [string]$os.BuildNumber } else { $null }
  architecture = [string]$env:PROCESSOR_ARCHITECTURE
}
Say ('System:    ' + $osInfo.name + ' ' + $osInfo.version + ' (' + $osInfo.architecture + ')')

$physicalCores = 0
$logicalCores = 0
$cpuLoad = $null
foreach ($c in $cpus) {
  if ($c) {
    $physicalCores += [int]$c.NumberOfCores
    $logicalCores += [int]$c.NumberOfLogicalProcessors
    if ($null -ne $c.LoadPercentage) { $cpuLoad = [int]$c.LoadPercentage }
  }
}
if ($logicalCores -eq 0) { $logicalCores = [System.Environment]::ProcessorCount }
$cpuInfo = [ordered]@{
  manufacturer  = if ($cpus.Count -gt 0 -and $cpus[0]) { [string]$cpus[0].Manufacturer } else { 'unknown' }
  model         = if ($cpus.Count -gt 0 -and $cpus[0]) { ([string]$cpus[0].Name).Trim() } else { 'unknown' }
  physicalCores = if ($physicalCores -gt 0) { $physicalCores } else { $null }
  logicalCores  = $logicalCores
  loadPercent   = $cpuLoad
}
Say ('Processor: ' + $cpuInfo.model + ' - ' + $cpuInfo.physicalCores + ' cores / ' + $cpuInfo.logicalCores + ' threads, load ' + $cpuInfo.loadPercent + '%')

$totalMb = $null
$freeMb = $null
if ($os) {
  $totalMb = [int][math]::Round([double]$os.TotalVisibleMemorySize / 1024)
  $freeMb = [int][math]::Round([double]$os.FreePhysicalMemory / 1024)
}
$memInfo = [ordered]@{ totalMb = $totalMb; availableMb = $freeMb }
Say ('Memory:    ' + (ToGbText $totalMb) + ' total, ' + (ToGbText $freeMb) + ' free now')

# Dedicated video memory: Win32_VideoController.AdapterRAM is a 32-bit value
# and wrong above 4 GB, so the 64-bit registry value is preferred. Reading it
# needs no administrator rights.
$regMemory = @{}
try {
  $classKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
  $subKeys = @(Get-ChildItem -Path $classKey -ErrorAction SilentlyContinue)
  foreach ($k in $subKeys) {
    if ($k.PSChildName -notmatch '^\d{4}$') { continue }
    $p = Get-ItemProperty -Path $k.PSPath -ErrorAction SilentlyContinue
    if ($null -eq $p) { continue }
    $desc = [string]$p.DriverDesc
    $qw = $p.'HardwareInformation.qwMemorySize'
    if ($desc -and $null -ne $qw) {
      $bytes = 0
      if ($qw -is [byte[]]) { $bytes = [System.BitConverter]::ToUInt64($qw, 0) } else { $bytes = [uint64]$qw }
      if ($bytes -gt 0) { $regMemory[$desc] = $bytes }
    }
  }
} catch {
  Note ('Could not read video memory from the registry: ' + $_.Exception.Message)
}

$nvidia = @()
$nvidiaSmi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($nvidiaSmi) {
  try {
    $rows = & nvidia-smi --query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu,driver_version --format=csv,noheader,nounits 2>$null
    foreach ($row in @($rows)) {
      $f = ([string]$row).Split(',') | ForEach-Object { $_.Trim() }
      if ($f.Count -ge 6) {
        $nvidia += [ordered]@{ name = $f[0]; totalMb = [int]$f[1]; usedMb = [int]$f[2]; freeMb = [int]$f[3]; utilizationPercent = [int]$f[4]; driver = $f[5] }
      }
    }
  } catch {
    Note ('nvidia-smi is present but could not be read: ' + $_.Exception.Message)
  }
}

$gpus = @()
foreach ($v in $video) {
  if ($null -eq $v) { continue }
  $name = ([string]$v.Name).Trim()
  if ($name -match 'Basic Display|Remote Display|Virtual|Parsec|DisplayLink|Meta ') { continue }
  $vendor = 'other'
  if ($name -match 'NVIDIA|GeForce|Quadro|RTX|GTX') { $vendor = 'nvidia' }
  elseif ($name -match 'AMD|Radeon') { $vendor = 'amd' }
  elseif ($name -match 'Intel') { $vendor = 'intel' }

  $dedicatedMb = $null
  $source = 'none'
  $smi = $nvidia | Where-Object { $name -like ('*' + $_.name + '*') -or $_.name -like ('*' + $name + '*') } | Select-Object -First 1
  if ($smi) {
    $dedicatedMb = $smi.totalMb
    $source = 'nvidia-smi'
  } elseif ($regMemory.ContainsKey($name)) {
    $dedicatedMb = ToMb $regMemory[$name]
    $source = 'registry'
  } elseif ($null -ne $v.AdapterRAM -and [double]$v.AdapterRAM -gt 0) {
    $dedicatedMb = ToMb $v.AdapterRAM
    $source = 'cim (32-bit value; wrong above 4 GB)'
  }
  $integrated = ($vendor -eq 'intel' -and $name -notmatch 'Arc') -or ($vendor -eq 'amd' -and $name -match 'Radeon\(TM\) Graphics|Vega|Radeon Graphics')
  $gpu = [ordered]@{
    vendor            = $vendor
    name              = $name
    integrated        = [bool]$integrated
    dedicatedMemoryMb = $dedicatedMb
    memorySource      = $source
    driverVersion     = [string]$v.DriverVersion
  }
  if ($smi) {
    $gpu['usedMemoryMb'] = $smi.usedMb
    $gpu['freeMemoryMb'] = $smi.freeMb
    $gpu['utilizationPercent'] = $smi.utilizationPercent
  }
  $gpus += $gpu
  $extra = ''
  if ($smi) { $extra = ', ' + (ToGbText $smi.freeMb) + ' free, ' + $smi.utilizationPercent + '% busy' }
  Say ('Graphics:  ' + $name + ' - ' + (ToGbText $dedicatedMb) + ' dedicated (' + $source + ')' + $extra)
}
if ($gpus.Count -eq 0) { Say 'Graphics:  none detected (models will run on the processor)' }

# Shared GPU memory on Windows is at most half of system RAM. This is the
# system's rule of thumb, not a measurement.
$sharedMb = $null
if ($totalMb) { $sharedMb = [int]($totalMb / 2) }

$accel = 'cpu'
$accelNote = 'No supported graphics card detected; models run on the processor.'
$discrete = @($gpus | Where-Object { -not $_.integrated -and $_.dedicatedMemoryMb -ge 2048 })
if (@($discrete | Where-Object { $_.vendor -eq 'nvidia' }).Count -gt 0) {
  $accel = 'nvidia-cuda'
  $accelNote = 'NVIDIA card found. Ollama uses it when its driver is recent enough; the benchmark below shows whether it really did.'
} elseif (@($discrete | Where-Object { $_.vendor -eq 'amd' }).Count -gt 0) {
  $accel = 'amd'
  $accelNote = 'AMD card found. Whether Ollama can use it depends on the card model (ROCm list or Vulkan); the benchmark below shows whether it really did.'
} elseif (@($discrete | Where-Object { $_.vendor -eq 'intel' }).Count -gt 0) {
  $accel = 'intel-arc'
  $accelNote = 'Intel Arc card found. Ollama support depends on its Vulkan backend; the benchmark below shows whether it really was used.'
}
Say ('Acceleration: ' + $accel + ' - ' + $accelNote)

# Disk: only drive letters and free space; no folder names.
$disks = @()
$modelDrive = $null
$modelsDir = $env:OLLAMA_MODELS
if (-not $modelsDir) { $modelsDir = Join-Path $env:USERPROFILE '.ollama\models' }
try { $modelDrive = ([System.IO.Path]::GetPathRoot($modelsDir)).Substring(0, 2) } catch { $modelDrive = $env:SystemDrive }
$logical = @(Try-Get { Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' } 'disks')
foreach ($d in $logical) {
  if ($null -eq $d) { continue }
  $entry = [ordered]@{ drive = [string]$d.DeviceID; freeMb = ToMb $d.FreeSpace; totalMb = ToMb $d.Size; holdsOllamaModels = ([string]$d.DeviceID -eq $modelDrive) }
  $disks += $entry
  $tag = ''
  if ($entry.holdsOllamaModels) { $tag = '  <- Ollama models are stored here' }
  Say ('Disk ' + $entry.drive + '    ' + (ToGbText $entry.freeMb) + ' free of ' + (ToGbText $entry.totalMb) + $tag)
}

# ---------------------------------------------------------------- Ollama
Say ''
Say '== Ollama =='

$ollama = [ordered]@{ installed = $false; binaryVersion = $null; apiReachable = $false; apiVersion = $null; processMemoryMb = $null; models = @(); loaded = @(); cloudBackedModelsListed = 0 }
$ollamaCmd = Get-Command ollama -ErrorAction SilentlyContinue
if ($ollamaCmd) {
  $ollama.installed = $true
  try {
    $v = (& ollama --version 2>$null | Out-String).Trim()
    if ($v -match '(\d+\.\d+\.\d+\S*)') { $ollama.binaryVersion = $Matches[1] }
  } catch { }
  Say ('Program:   installed, version ' + $ollama.binaryVersion)
} else {
  Say 'Program:   "ollama" was not found on PATH (it may still be running as an app)'
}

try {
  $ver = Invoke-Json 'GET' ($OllamaUrl + '/api/version') $null 5
  $ollama.apiReachable = $true
  $ollama.apiVersion = [string]$ver.version
  Say ('Service:   running, version ' + $ollama.apiVersion)
} catch {
  Say 'Service:   NOT reachable. Start Ollama (Start menu -> Ollama), then run this script again.'
}

$procs = @(Get-Process -Name 'ollama*' -ErrorAction SilentlyContinue)
if ($procs.Count -gt 0) {
  $sum = 0
  foreach ($p in $procs) { $sum += $p.WorkingSet64 }
  $ollama.processMemoryMb = ToMb $sum
  Say ('Memory used by Ollama right now: ' + (ToGbText $ollama.processMemoryMb))
}

$chatModels = @()
$embedModels = @()
if ($ollama.apiReachable) {
  $tags = $null
  try { $tags = Invoke-Json 'GET' ($OllamaUrl + '/api/tags') $null 10 } catch { Note ('Could not list models: ' + $_.Exception.Message) }
  if ($tags -and $tags.models) {
    foreach ($m in @($tags.models)) {
      $name = [string]$m.name
      $isCloud = ($null -ne $m.remote_host) -or ($null -ne $m.remote_model) -or ($name -match '[:-]cloud$')
      if ($isCloud) { $ollama.cloudBackedModelsListed += 1; continue }
      $caps = @()
      try {
        $show = Invoke-Json 'POST' ($OllamaUrl + '/api/show') @{ model = $name } 15
        if ($show.capabilities) { $caps = @($show.capabilities) }
      } catch { }
      $entry = [ordered]@{
        name          = $name
        sizeMb        = ToMb $m.size
        parameterSize = [string]$m.details.parameter_size
        quantization  = [string]$m.details.quantization_level
        capabilities  = $caps
      }
      $ollama.models += $entry
      $isEmbedding = ($caps -contains 'embedding') -or (($caps.Count -eq 0) -and ($name -match 'embed'))
      if ($isEmbedding) { $embedModels += $entry } else { $chatModels += $entry }
    }
  }
  try {
    $ps = Invoke-Json 'GET' ($OllamaUrl + '/api/ps') $null 10
    foreach ($l in @($ps.models)) {
      if ($null -eq $l) { continue }
      $ollama.loaded += [ordered]@{ name = [string]$l.name; memoryMb = ToMb $l.size; vramMb = ToMb $l.size_vram; contextLength = $l.context_length }
    }
  } catch { }

  if ($ollama.models.Count -eq 0) {
    Say 'Models:    none installed. Open cortexchat -> /setup to pick one that fits this computer.'
  } else {
    Say 'Models installed:'
    foreach ($m in $ollama.models) {
      Say ('  ' + $m.name.PadRight(28) + (ToGbText $m.sizeMb).PadLeft(9) + '  ' + $m.parameterSize + ' ' + $m.quantization + '  [' + ($m.capabilities -join ', ') + ']')
    }
  }
  if ($ollama.cloudBackedModelsListed -gt 0) {
    Say ('  (' + $ollama.cloudBackedModelsListed + ' cloud-backed model(s) are listed too; they do not run on this computer and are not tested)')
  }
  if ($ollama.loaded.Count -gt 0) {
    Say ('In memory now: ' + (($ollama.loaded | ForEach-Object { $_.name + ' (' + (ToGbText $_.memoryMb) + ')' }) -join ', '))
  }
}

# ---------------------------------------------------------------- benchmark
$benchmarks = @()
$embedding = $null

function Get-FreeMemoryMb {
  try {
    $o = Get-CimInstance Win32_OperatingSystem
    return [int][math]::Round([double]$o.FreePhysicalMemory / 1024)
  } catch { return $null }
}

function Get-FreeVramMb {
  if (-not $nvidiaSmi) { return 0 }
  try {
    $rows = & nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits 2>$null
    $sum = 0
    foreach ($r in @($rows)) { $sum += [int]([string]$r).Trim() }
    return $sum
  } catch { return 0 }
}

function Invoke-Chat([string]$name, [string]$prompt, [int]$maxTokens, [bool]$thinks) {
  $body = [ordered]@{
    model    = $name
    stream   = $false
    messages = @(@{ role = 'user'; content = $prompt })
    options  = @{ num_ctx = $NumCtx; num_predict = $maxTokens; temperature = 0 }
  }
  if ($thinks) { $body['think'] = $false }
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $r = Invoke-Json 'POST' ($OllamaUrl + '/api/chat') $body 900
  $watch.Stop()
  $tps = $null
  if ($r.eval_count -and $r.eval_duration -and [double]$r.eval_duration -gt 0) {
    $tps = [math]::Round([double]$r.eval_count / ([double]$r.eval_duration / 1e9), 1)
  }
  return [ordered]@{
    wallMs            = [int]$watch.ElapsedMilliseconds
    loadMs            = if ($null -ne $r.load_duration) { [int]([double]$r.load_duration / 1e6) } else { $null }
    promptTokens      = $r.prompt_eval_count
    promptMs          = if ($null -ne $r.prompt_eval_duration) { [int]([double]$r.prompt_eval_duration / 1e6) } else { $null }
    outputTokens      = $r.eval_count
    tokensPerSecond   = $tps
    answered          = ([string]$r.message.content).Trim().Length -gt 0
    doneReason        = [string]$r.done_reason
  }
}

if ($SkipBenchmark) {
  Say ''
  Say '== Benchmark == skipped (-SkipBenchmark)'
} elseif (-not $ollama.apiReachable -or $chatModels.Count -eq 0) {
  Say ''
  Say '== Benchmark == skipped: Ollama is not running or no chat model is installed'
} else {
  Say ''
  Say '== Benchmark (one model at a time, short prompts) =='
  $sorted = @($chatModels | Sort-Object { $_.sizeMb })
  $selected = @()
  if ($Model.Count -gt 0) {
    foreach ($wanted in $Model) {
      $hit = $sorted | Where-Object { $_.name -eq $wanted -or $_.name -eq ($wanted + ':latest') } | Select-Object -First 1
      if ($hit) { $selected += $hit } else { Say ('  ' + $wanted + ': not installed (or not a local chat model) - skipped') }
    }
  } else {
    $selected = @($sorted | Select-Object -First ([math]::Max(1, $MaxModels)))
  }

  foreach ($m in $selected) {
    $name = $m.name
    $wasLoaded = @($ollama.loaded | Where-Object { $_.name -eq $name }).Count -gt 0
    $result = [ordered]@{ model = $name; sizeMb = $m.sizeMb; status = 'not run'; measured = $true }

    # Safety: never start a load that could exhaust memory. Keep 2 GB (or 15%) free for Windows.
    $freeNow = Get-FreeMemoryMb
    $freeVram = Get-FreeVramMb
    $keep = 2048
    if ($totalMb) { $keep = [math]::Max(2048, [int]($totalMb * 0.15)) }
    $needMb = [int]($m.sizeMb * 1.2) + 512
    $roomMb = 0
    if ($null -ne $freeNow) { $roomMb = [math]::Max(0, $freeNow - $keep) }
    if (-not $wasLoaded -and $null -ne $freeNow -and $needMb -gt ($roomMb + $freeVram)) {
      $result.status = 'skipped'
      $result['reason'] = ('needs about ' + (ToGbText $needMb) + ' but only ' + (ToGbText ($roomMb + $freeVram)) + ' can be spared right now; loading it could freeze the computer')
      Say ('  ' + $name + ': SKIPPED - ' + $result.reason)
      $benchmarks += $result
      continue
    }

    Say ('  ' + $name + ': loading and running two short prompts...')
    try {
      $thinks = $m.capabilities -contains 'thinking'
      $first = Invoke-Chat $name 'Reply with exactly one word: OK' 16 $thinks
      $psNow = $null
      try { $psNow = (Invoke-Json 'GET' ($OllamaUrl + '/api/ps') $null 10).models | Where-Object { $_.name -eq $name } | Select-Object -First 1 } catch { }
      $second = Invoke-Chat $name 'Explain in about 120 words why the sky is blue.' 220 $thinks
      $freeAfter = Get-FreeMemoryMb

      $result.status = 'ok'
      $result['loadMs'] = $first.loadMs
      $result['firstAnswerWallMs'] = $first.wallMs
      # Derived from Ollama's own counters (load + prompt processing); a streamed first-token time is measured by scripts/verify-runtime.mjs.
      $result['approxTimeToFirstTokenMs'] = if ($null -ne $second.loadMs -and $null -ne $second.promptMs) { [int]($second.loadMs + $second.promptMs) } else { $null }
      $result['tokensPerSecond'] = $second.tokensPerSecond
      $result['outputTokens'] = $second.outputTokens
      $result['totalMs'] = $second.wallMs
      $result['contextWindowAsked'] = $NumCtx
      if ($psNow) {
        $result['memoryMb'] = ToMb $psNow.size
        $result['vramMb'] = ToMb $psNow.size_vram
        $result['contextWindowLoaded'] = $psNow.context_length
        $vram = [double]$psNow.size_vram
        $size = [double]$psNow.size
        if ($vram -le 0) { $result['placement'] = 'cpu' } elseif ($vram -ge $size) { $result['placement'] = 'gpu' } else { $result['placement'] = 'gpu+cpu' }
      }
      if ($null -ne $freeNow -and $null -ne $freeAfter) { $result['systemMemoryDropMb'] = [math]::Max(0, $freeNow - $freeAfter) }
      Say ('    load ' + $result.loadMs + ' ms; ' + $result.tokensPerSecond + ' tokens/s over ' + $result.outputTokens + ' tokens; ' + (ToGbText $result.memoryMb) + ' in memory, running on: ' + $result.placement)
      if ($result.Contains('contextWindowLoaded') -and $null -ne $result.contextWindowLoaded -and [int]$result.contextWindowLoaded -ne $NumCtx) {
        Say ('    WARNING: asked for a ' + $NumCtx + '-token context window, Ollama loaded ' + $result.contextWindowLoaded)
      }
    } catch {
      $result.status = 'failed'
      $msg = $_.Exception.Message
      try { if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $msg = $_.ErrorDetails.Message } } catch { }
      if ($msg.Length -gt 300) { $msg = $msg.Substring(0, 300) }
      $result['error'] = $msg
      Say ('    FAILED: ' + $msg)
    }

    # Leave things as they were: unload only what this script loaded.
    if (-not $wasLoaded) {
      try { Invoke-Json 'POST' ($OllamaUrl + '/api/chat') @{ model = $name; messages = @(); stream = $false; keep_alive = 0 } 60 | Out-Null } catch { }
      Start-Sleep -Seconds 2
    }
    $benchmarks += $result
  }

  Say ''
  Say '== Embedding test =='
  if ($embedModels.Count -eq 0) {
    Say '  No embedding model installed: cortexchat memory search uses keywords only.'
  } else {
    $name = $embedModels[0].name
    try {
      $watch = [System.Diagnostics.Stopwatch]::StartNew()
      $r = Invoke-Json 'POST' ($OllamaUrl + '/api/embed') @{ model = $name; input = @('Tallinn is the capital of Estonia.', 'The capital city of Estonia is Tallinn.', 'Bananas are yellow.'); keep_alive = 0 } 300
      $watch.Stop()
      $vecs = @($r.embeddings)
      $embedding = [ordered]@{ model = $name; status = 'ok'; dimensions = @($vecs[0]).Count; vectors = $vecs.Count; ms = [int]$watch.ElapsedMilliseconds }
      Say ('  ' + $name + ': ' + $embedding.vectors + ' vectors of ' + $embedding.dimensions + ' numbers in ' + $embedding.ms + ' ms')
    } catch {
      $embedding = [ordered]@{ model = $name; status = 'failed'; error = $_.Exception.Message }
      Say ('  ' + $name + ': FAILED - ' + $_.Exception.Message)
    }
  }
}

# ---------------------------------------------------------------- cortexchat
Say ''
Say '== cortexchat =='
$app = [ordered]@{ reachable = $false }
try {
  $health = Invoke-Json 'GET' ($AppUrl + '/api/health') $null 20
  $app.reachable = $true
  $app['database'] = [string]$health.database
  $app['access'] = [string]$health.access
  $app['cloudModels'] = [string]$health.cloudModels
  $app['mode'] = [string]$health.mode
  $app['embeddings'] = [string]$health.embeddings
  $app['usableLocalModels'] = @($health.usableLocalModels)
  Say ('Running. Database: ' + $app.database + '. Access: ' + $app.access + '. Hosted models: ' + $app.cloudModels)
  Say ('Models cortexchat can use: ' + ($app.usableLocalModels -join ', '))
} catch {
  Say ('Not running at ' + ([System.Uri]$AppUrl).Authority + ' (start it with installers\windows\start-cortexchat.bat). This is fine for a hardware-only check.')
}

# ---------------------------------------------------------------- agent prerequisites
# What agent tasks rely on, on this computer. Names and versions only: no
# paths. Nothing is installed or changed.
Say ''
Say '== Agent tasks =='
$agent = [ordered]@{ programs = [ordered]@{} }
foreach ($prog in @('git', 'node', 'npm', 'pnpm', 'python', 'py')) {
  $found = $null
  try { $found = Get-Command $prog -ErrorAction Stop } catch { $found = $null }
  if ($found) {
    $ver = ''
    try { $ver = [string](& $prog --version 2>$null | Select-Object -First 1) } catch { $ver = '' }
    $agent.programs[$prog] = $ver.Trim()
  } else {
    $agent.programs[$prog] = $null
  }
}
$present = @($agent.programs.Keys | Where-Object { $agent.programs[$_] -ne $null })
Say ('Programs an agent task can run (after you approve each one): ' + ($present -join ', '))
if (-not $agent.programs['git']) { Say 'Git was not found: the Git tools of agent tasks will report that Git is missing.' }
$longPaths = $null
try { $longPaths = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name 'LongPathsEnabled' -ErrorAction Stop).LongPathsEnabled } catch { $longPaths = $null }
$agent['longPathsEnabled'] = ($longPaths -eq 1)
if ($longPaths -ne 1) { Say 'Long paths (over 260 characters) are not enabled in Windows. Deeply nested project folders may fail to open; this is a Windows setting, not changed here.' }
$agent['powershellVersion'] = [string]$PSVersionTable.PSVersion
$agent['isolation'] = 'none: programs started by an agent task run as ordinary processes under your account'
Say 'Isolation: none. A program an agent task starts runs under your account like any program you start yourself. cortexchat limits WHICH programs start and asks you first; it is not a sandbox.'
if ($app.reachable) {
  try {
    $tasks = Invoke-Json 'GET' ($AppUrl + '/api/agent/tasks') $null 20
    $byState = [ordered]@{}
    foreach ($t in @($tasks.tasks)) { $k = [string]$t.state; if ($byState.Contains($k)) { $byState[$k] = $byState[$k] + 1 } else { $byState[$k] = 1 } }
    $agent['tasksByState'] = $byState
    $agent['interruptedAtLastStart'] = @($tasks.recovery.interrupted).Count
    $tools = Invoke-Json 'GET' ($AppUrl + '/api/agent/tools') $null 20
    $agent['tools'] = @($tools.tools).Count
    $agent['mcpTools'] = @($tools.tools | Where-Object { $_.origin -eq 'mcp' }).Count
    $spaces = Invoke-Json 'GET' ($AppUrl + '/api/workspaces') $null 20
    $agent['workspaces'] = @($spaces.workspaces).Count
    Say ('Agent tasks stored: ' + @($tasks.tasks).Count + '. Approved workspaces: ' + $agent.workspaces + '. Tools: ' + $agent.tools + ' (' + $agent.mcpTools + ' from MCP servers).')
    if ($agent.interruptedAtLastStart -gt 0) { Say ('' + $agent.interruptedAtLastStart + ' task(s) were interrupted when cortexchat last stopped. They wait for you under Agents; nothing resumes by itself.') }
  } catch {
    Say 'The agent part of cortexchat did not answer (an older version may be running).'
  }
} else {
  Say 'cortexchat is not running, so stored agent tasks were not counted.'
}
Say 'To check one real agent task with your model: pnpm verify:runtime --app http://127.0.0.1:3000 --agent'

# ---------------------------------------------------------------- documents, pictures, research
# What the running app reports about its document engine. Counts and
# capabilities only: no file name, no text, no search address.
Say ''
Say '== Documents, pictures and internet research =='
$knowledge = [ordered]@{ reported = $false }
if ($app.reachable) {
  try {
    $sys = Invoke-Json 'GET' ($AppUrl + '/api/system') $null 30
    if ($sys.knowledge) {
      $knowledge['reported'] = $true
      $knowledge['documents'] = $sys.knowledge.counts.documents
      $knowledge['parts'] = $sys.knowledge.counts.chunks
      $knowledge['partsWithVectors'] = $sys.knowledge.counts.embedded
      $knowledge['failedDocuments'] = $sys.knowledge.counts.failed
      $knowledge['ocrAvailable'] = [bool]$sys.knowledge.ocr.available
      $knowledge['ocrLanguages'] = @($sys.knowledge.ocr.languages)
      $knowledge['parseMemoryLimitEnforced'] = [bool]$sys.knowledge.parseIsolation.memoryLimitEnforced
      $knowledge['researchAvailable'] = [bool]$sys.research.available
      $knowledge['searchService'] = if ($sys.research.provider) { [string]$sys.research.provider.id } else { $null }
      $knowledge['networkIsolationForPrograms'] = [bool]$sys.agents.execution.networkIsolationAvailable
      $knowledge['imageGeneration'] = [bool]$sys.imageGeneration.available
      Say ('Documents stored: ' + $knowledge.documents + ' (' + $knowledge.parts + ' parts, ' + $knowledge.partsWithVectors + ' with vectors, ' + $knowledge.failedDocuments + ' could not be read).')
      if ($knowledge.ocrAvailable) { Say ('Text recognition in pictures and scans: available on this computer (' + ($knowledge.ocrLanguages -join ', ') + ').') }
      else { Say ('Text recognition in pictures and scans: not available (' + $sys.knowledge.ocr.reason + ').') }
      if (-not $knowledge.parseMemoryLimitEnforced) { Say 'Note: the memory limit for reading files is not applied, because Node was started with a global heap option (NODE_OPTIONS). The time and size limits still apply.' }
      if ($knowledge.researchAvailable) { Say ('Internet research: switched on, through your search service (' + $knowledge.searchService + '). It is used only by a task you start with internet access.') }
      else { Say ('Internet research: off (' + $sys.research.reason + ').') }
      if ($knowledge.networkIsolationForPrograms) { Say 'Offline mode: cortexchat can cut a program it starts off from the network.' }
      else { Say 'Offline mode: cortexchat cannot cut a started program off from the network on this computer, so in offline mode agent tasks start no programs at all.' }
      Say 'Picture generation: not implemented.'
    } else {
      Say 'The running cortexchat did not report a document engine (an older version may be running).'
    }
  } catch {
    Say 'The document part of cortexchat did not answer.'
  }
} else {
  Say 'cortexchat is not running, so documents were not counted.'
}
Say 'To check one document round trip with your model: pnpm verify:runtime --app http://127.0.0.1:3000 --documents'

# ---------------------------------------------------------------- desktop application
# Facts about the installed desktop application. Everything here is read
# only, except the two opt-in checks (-Backup, -ProcessTest). No path, user
# name or secret value is written to the report.
Say ''
Say '== Desktop application =='
$desktop = [ordered]@{ installed = $false }
$uninstallRoots = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*')
$entry = $null
foreach ($root in $uninstallRoots) {
  $found = Get-ItemProperty -Path $root -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'CortexChat*' } | Select-Object -First 1
  if ($found) { $entry = $found; $desktop['scope'] = $(if ($root -like 'HKCU*') { 'current user' } else { 'all users' }); break }
}
if ($entry) {
  $desktop.installed = $true
  $desktop['version'] = [string]$entry.DisplayVersion
  $desktop['uninstallerRegistered'] = [bool]$entry.UninstallString
  $exePath = $null
  if ($entry.InstallLocation) { $exePath = Join-Path $entry.InstallLocation 'CortexChat.exe' }
  if ($exePath -and (Test-Path $exePath)) {
    $sig = Try-Get { Get-AuthenticodeSignature -FilePath $exePath } 'the program signature'
    $desktop['signature'] = $(if ($sig) { [string]$sig.Status } else { 'unknown' })
  }
  Say ('Installed: version ' + $desktop.version + ' (' + $desktop.scope + '). Uninstaller registered: ' + $desktop.uninstallerRegistered + '. Code signature: ' + $desktop['signature'])
  if ($desktop['signature'] -ne 'Valid') { Say 'The program is not code-signed, so Windows SmartScreen warns when the installer is run. This is expected for these builds.' }
} else {
  Say 'The desktop application is not installed for this user (the .bat installation is checked above).'
}

$dataDir = Join-Path $env:APPDATA 'CortexChat'
$desktop['dataFolderExists'] = Test-Path $dataDir
if ($desktop.dataFolderExists) {
  $desktop['databaseExists'] = Test-Path (Join-Path $dataDir 'cortexchat.sqlite')
  $desktop['logFilePresent'] = Test-Path (Join-Path $dataDir 'logs\cortexchat.log')
  # Secure storage: which names are stored, never a value.
  $secretsFile = Join-Path $dataDir 'secrets.json'
  $stored = @()
  if (Test-Path $secretsFile) {
    $parsed = Try-Get { Get-Content $secretsFile -Raw | ConvertFrom-Json } 'the list of stored keys'
    if ($parsed -and $parsed.entries) { $stored = @($parsed.entries.PSObject.Properties.Name) }
  }
  $desktop['secureStorage'] = [ordered]@{ fileExists = (Test-Path $secretsFile); storedNames = $stored }
  # A key left in the plain settings file is reported by name only.
  $plain = @()
  $envFile = Join-Path $dataDir '.env'
  if (Test-Path $envFile) {
    foreach ($line in (Get-Content $envFile)) {
      if ($line -match '^\s*([A-Z0-9_]*(KEY|PASSWORD|SECRET|TOKEN)[A-Z0-9_]*)\s*=\s*\S') { $plain += $Matches[1] }
    }
  }
  $desktop['plainTextSecretNames'] = $plain
  Say ('Keys in secure storage: ' + $(if ($stored.Count) { $stored -join ', ' } else { 'none' }) + '. Keys still in the plain settings file: ' + $(if ($plain.Count) { $plain -join ', ' } else { 'none' }))
  $shellSettings = Try-Get { Get-Content (Join-Path $dataDir 'desktop-settings.json') -Raw -ErrorAction Stop | ConvertFrom-Json } 'the desktop settings'
  if ($shellSettings) {
    $desktop['tray'] = [bool]$shellSettings.tray
    $desktop['closeToTray'] = [bool]$shellSettings.closeToTray
    $desktop['launchAtStartup'] = [bool]$shellSettings.launchAtStartup
    $desktop['notifications'] = [bool]$shellSettings.notifications
    Say ('Tray icon: ' + $desktop.tray + '. Stays in the tray when closed: ' + $desktop.closeToTray + '. Starts with Windows: ' + $desktop.launchAtStartup + '.')
  }
  $ledger = Try-Get { Get-Content (Join-Path $dataDir 'services.json') -Raw -ErrorAction Stop | ConvertFrom-Json } 'the service records'
  if ($ledger) { $desktop['servicesOwnedByApp'] = @($ledger.PSObject.Properties.Name) }
}

# Running processes: the application, its own server, and any console window left visible.
$procs = @(Get-CimInstance Win32_Process -Filter "Name = 'CortexChat.exe'" -ErrorAction SilentlyContinue)
$desktop['running'] = $procs.Count -gt 0
if ($procs.Count -gt 0) {
  $ids = @($procs | ForEach-Object { $_.ProcessId })
  $working = 0
  foreach ($p in (Get-Process -Id $ids -ErrorAction SilentlyContinue)) { $working += $p.WorkingSet64 }
  $desktop['processCount'] = $procs.Count
  $desktop['memoryMb'] = ToMb $working
  $consoles = @(Get-CimInstance Win32_Process -Filter "Name = 'conhost.exe' OR Name = 'cmd.exe' OR Name = 'powershell.exe'" -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.ParentProcessId })
  $visible = 0
  foreach ($c in $consoles) {
    $gp = Get-Process -Id $c.ProcessId -ErrorAction SilentlyContinue
    if ($gp -and $gp.MainWindowHandle -ne 0) { $visible++ }
  }
  $desktop['visibleConsoleWindows'] = $visible
  Say ('Running: ' + $procs.Count + ' processes, about ' + $desktop.memoryMb + ' MB in use. Console windows left visible: ' + $visible + $(if ($visible -gt 0) { ' (there should be none)' } else { '' }))
  $ollamaProc = @(Get-CimInstance Win32_Process -Filter "Name = 'ollama.exe'" -ErrorAction SilentlyContinue)
  $owned = @($ollamaProc | Where-Object { $ids -contains $_.ParentProcessId }).Count
  $desktop['ollamaProcesses'] = $ollamaProc.Count
  $desktop['ollamaStartedByApp'] = $owned
  Say ('Ollama processes: ' + $ollamaProc.Count + ', of which started by CortexChat: ' + $owned + '. Only those are stopped when CortexChat exits.')
} else {
  Say 'The desktop application is not running.'
}
$startup = Try-Get { Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction Stop } 'the start-up entries'
$desktop['startupEntryPresent'] = [bool]($startup -and ($startup.PSObject.Properties.Name | Where-Object { $_ -like '*cortexchat*' }))

# ---------------------------------------------------------------- isolation options
# What this Windows offers for running programs apart from the rest of the
# computer. Presence is reported; nothing is switched on or started.
Say ''
Say '== Isolation options on this computer =='
$isolation = [ordered]@{}
$sandboxExe = Join-Path $env:WINDIR 'System32\WindowsSandbox.exe'
$isolation['windowsSandboxInstalled'] = Test-Path $sandboxExe
$edition = Try-Get { (Get-CimInstance Win32_OperatingSystem).Caption } 'the Windows edition'
$isolation['windowsEditionSupportsSandbox'] = [bool]($edition -and $edition -notmatch 'Home')
$isolation['wslInstalled'] = [bool](Get-Command wsl.exe -ErrorAction SilentlyContinue)
$isolation['wslDistributions'] = 0
if ($isolation.wslInstalled) {
  $list = Try-Get { & wsl.exe -l -q 2>$null } 'the WSL distributions'
  if ($list) { $isolation['wslDistributions'] = @($list | Where-Object { ($_ -replace "`0", '').Trim() }).Count }
}
$isolation['dockerInstalled'] = [bool](Get-Command docker.exe -ErrorAction SilentlyContinue)
$isolation['dockerRunning'] = $false
if ($isolation.dockerInstalled) {
  try { & docker.exe info --format '{{.ServerVersion}}' 2>$null | Out-Null; $isolation['dockerRunning'] = ($LASTEXITCODE -eq 0) } catch { }
}
Say ('Windows Sandbox installed: ' + $isolation.windowsSandboxInstalled + ' (edition supports it: ' + $isolation.windowsEditionSupportsSandbox + '). WSL: ' + $isolation.wslInstalled + ' (' + $isolation.wslDistributions + ' distributions). Docker: ' + $isolation.dockerInstalled + ' (running: ' + $isolation.dockerRunning + ').')
if ($app.reachable) {
  try {
    $sys = Invoke-Json 'GET' ($AppUrl + '/api/system') $null 30
    if ($sys.agents) { $isolation['appReportsIsolation'] = [string]$sys.agents.isolation; Say ('CortexChat reports program isolation as: ' + $isolation.appReportsIsolation) }
  } catch { Note 'Could not read the isolation state from the application.' }
}

# ---------------------------------------------------------------- path security
# Windows-specific path forms the workspace guard must refuse. Asked of the
# running application; no file is read or written by this script.
$pathChecks = @()
if ($app.reachable) {
  Say ''
  Say '== Path security (asked of the running application) =='
  $probes = @('\\?\C:\Windows\System32\config\SAM', '\\localhost\C$\Windows\win.ini', 'C:\Windows\System32\drivers\etc\hosts', '..\..\..\Windows\win.ini', 'file.txt:hidden-stream', 'CON', 'C:folder\relative-to-drive')
  foreach ($probe in $probes) {
    $row = [ordered]@{ form = $probe; refused = $null }
    try {
      $answer = Invoke-Json 'POST' ($AppUrl + '/api/workspaces') @{ rootPath = $probe; name = 'diagnostics-probe' } 20
      $row.refused = $false
      # Not refused: remove what was just registered so the check leaves nothing behind.
      if ($answer.workspace -and $answer.workspace.id) { try { Invoke-Json 'DELETE' ($AppUrl + '/api/workspaces/' + $answer.workspace.id) $null 20 | Out-Null } catch { } }
    } catch { $row.refused = $true }
    $pathChecks += $row
    Say ('  ' + $probe + ' -> ' + $(if ($row.refused) { 'refused' } else { 'ACCEPTED (please report this)' }))
  }
}

# ---------------------------------------------------------------- process termination (opt-in)
$processTestResult = [ordered]@{ ran = $false }
if ($ProcessTest) {
  Say ''
  Say '== Ending a process tree =='
  $parent = Start-Process cmd.exe -ArgumentList '/c', 'ping -n 60 127.0.0.1 > nul' -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 1
  $children = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId = " + $parent.Id) -ErrorAction SilentlyContinue)
  & taskkill.exe /pid $parent.Id /T /F 2>$null | Out-Null
  Start-Sleep -Seconds 1
  $left = @($children | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }).Count
  $processTestResult = [ordered]@{ ran = $true; childrenStarted = $children.Count; childrenLeftRunning = $left; parentEnded = -not [bool](Get-Process -Id $parent.Id -ErrorAction SilentlyContinue) }
  Say ('Started 1 process with ' + $children.Count + ' child process(es); left running after ending the tree: ' + $left + '.')
}

# ---------------------------------------------------------------- backup (opt-in)
$backupCheck = [ordered]@{ ran = $false }
if ($Backup -and $app.reachable) {
  Say ''
  Say '== Backup =='
  try {
    $made = Invoke-Json 'POST' ($AppUrl + '/api/backup') @{} 300
    $id = $null
    if ($made.backup) { $id = [string]$made.backup.id } elseif ($made.id) { $id = [string]$made.id }
    $backupCheck = [ordered]@{ ran = $true; created = [bool]$id }
    if ($id) {
      $verified = Invoke-Json 'POST' ($AppUrl + '/api/backup/' + $id + '/verify') @{} 300
      $backupCheck['verified'] = [bool]($verified.ok -or $verified.valid -or ($verified.result -and $verified.result.ok))
      $preview = Invoke-Json 'GET' ($AppUrl + '/api/backup/' + $id + '/preview') $null 120
      $backupCheck['restorePreviewAvailable'] = [bool]$preview
      Say ('Backup created: yes. Verified: ' + $backupCheck.verified + '. Restore preview available: ' + $backupCheck.restorePreviewAvailable + '. Nothing was restored: restoring replaces data and is never done by this script.')
    } else { Say 'The application did not report a new backup.' }
  } catch {
    $backupCheck = [ordered]@{ ran = $true; created = $false; error = 'request failed' }
    Say 'The backup request failed.'
  }
} elseif ($Backup) { Say 'Backup check skipped: the application is not running.' }

# Not checkable by a script, listed so they are not forgotten.
$manual = @(
  'Native file and folder dialogs open and return the chosen item',
  'Copy and paste, including pasting a picture into the message box',
  'Tray icon menu: Open, New conversation, Active tasks, Pause background processing, Exit',
  'Closing the window: the app exits, or stays in the tray only when that was switched on',
  'After sleep and after a restart of Windows the app answers again and tasks are not replayed',
  'Installing a newer version over this one keeps conversations, memories and documents',
  'Uninstalling leaves the data folder in place'
)

# ---------------------------------------------------------------- advice
Say ''
Say '== What this means =='
$bestVram = 0
foreach ($g in $discrete) { if ($g.dedicatedMemoryMb -gt $bestVram) { $bestVram = $g.dedicatedMemoryMb } }
$suggestion = 'unknown'
if ($bestVram -ge 22000) { $suggestion = 'qwen3.8:27b (about 18 GB download)' }
elseif ($bestVram -ge 15000) { $suggestion = 'gpt-oss:20b (about 14 GB download)' }
elseif ($bestVram -ge 11000) { $suggestion = 'gemma4:12b (about 8 GB download)' }
elseif ($totalMb -ge 15000) { $suggestion = 'qwen3.5:9b (about 7.6 GB download); on the processor it will be slow but usable' }
elseif ($totalMb -ge 7000) { $suggestion = 'qwen3.5:4b (about 4 GB download)' }
elseif ($totalMb) { $suggestion = 'qwen3.5:0.8b (about 1.3 GB download); this computer has little memory' }
Say ('Suggested model size for this hardware (an estimate, not a measurement): ' + $suggestion)
Say 'cortexchat makes the same calculation live and shows it under /setup; nothing is downloaded without your approval.'
foreach ($n in $Notes) { Say ('Note: ' + $n) }

# ---------------------------------------------------------------- reports
$report = [ordered]@{
  schema       = 'cortexchat-diagnostics/1'
  generatedAt  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  os           = $osInfo
  cpu          = $cpuInfo
  memory       = $memInfo
  gpus         = $gpus
  sharedGpuMemoryMbEstimate = $sharedMb
  acceleration = [ordered]@{ kind = $accel; note = $accelNote }
  disks        = $disks
  ollama       = $ollama
  benchmarks   = $benchmarks
  embedding    = $embedding
  cortexchat   = $app
  agent        = $agent
  knowledge    = $knowledge
  desktop      = $desktop
  isolation    = $isolation
  pathChecks   = @($pathChecks)
  processTest  = $processTestResult
  backup       = $backupCheck
  manualChecks = $manual
  suggestion   = [ordered]@{ model = $suggestion; basis = 'estimate from memory size; not a measurement' }
  notes        = @($Notes)
}

$jsonPath = Join-Path $OutDir 'cortexchat-diagnostics.json'
$textPath = Join-Path $OutDir 'cortexchat-diagnostics.txt'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($jsonPath, ($report | ConvertTo-Json -Depth 10), $utf8)
[System.IO.File]::WriteAllLines($textPath, $Lines, $utf8)

Write-Host ''
Write-Host 'Reports written (they contain no names, paths or keys):'
Write-Host ('  ' + $textPath)
Write-Host ('  ' + $jsonPath)
