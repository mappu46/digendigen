$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$node = Join-Path $root 'runtime\node.exe'
$app = Join-Path $root 'app'
$serverEntry = Join-Path $app 'server\index.mjs'
# The app downloads a new version into update\. The launcher renames that before
# installing, so it never deletes a newer download. The replaced version is kept.
$staged = Join-Path $root 'update'
$pending = Join-Path $root 'update.installing'
$previous = Join-Path $root 'app.previous'
$stdout = Join-Path $root 'server.log'
$stderr = Join-Path $root 'server-error.log'
$server = $null

function Move-Folder($from, $to) {
  # Antivirus can hold freshly written files open for a moment.
  for ($attempt = 1; ; $attempt++) {
    try {
      [System.IO.Directory]::Move($from, $to)
      return
    }
    catch {
      if ($attempt -ge 20) { throw }
      Start-Sleep -Milliseconds 500
    }
  }
}

function Restore-PreviousVersion {
  if (Test-Path -LiteralPath $app) { Remove-Item -LiteralPath $app -Recurse -Force }
  Move-Folder $previous $app
}

function Install-Update {
  # Missing when an earlier install was interrupted after swapping the program.
  $newApp = Join-Path $pending 'app'
  if (Test-Path -LiteralPath $newApp) {
    if (Test-Path -LiteralPath $previous) { Remove-Item -LiteralPath $previous -Recurse -Force }
    Move-Folder $app $previous
    Move-Folder $newApp $app
  }
  $script:swapped = $true
  # Language files and the README sit beside the program.
  Get-ChildItem -LiteralPath $pending -File |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $root -Force }
}

function Stop-Server {
  if ($script:server -and !$script:server.HasExited) {
    Stop-Process -Id $script:server.Id -Force -ErrorAction SilentlyContinue
    $script:server.WaitForExit()
  }
}

# -NoNewWindow ties the server to this window, so closing the window stops it.
function Start-Server {
  $script:server = Start-Process `
    -FilePath $node `
    -ArgumentList ('"' + $serverEntry + '"') `
    -WorkingDirectory $root `
    -PassThru `
    -NoNewWindow `
    -RedirectStandardOutput $stdout `
    -RedirectStandardError $stderr

  for ($attempt = 0; $attempt -lt 60 -and !$script:server.HasExited; $attempt++) {
    try {
      $response = Invoke-WebRequest -Uri "$url/api/state" -UseBasicParsing -TimeoutSec 2
      if ($response.StatusCode -eq 200) { return $true }
    }
    catch {}
    Start-Sleep -Seconds 1
  }
  Stop-Server
  return $false
}

if (!(Test-Path -LiteralPath $node)) {
  throw "The bundled runtime is missing: $node"
}
# Held while this window is open: two launchers would update each other's files.
# It holds the address, so starting the app again just reopens the page.
$lockFile = Join-Path $root 'running.txt'
try {
  $lock = [System.IO.File]::Open($lockFile, 'Create', 'Write', 'Read')
}
catch {
  $running = Get-Content -LiteralPath $lockFile -ErrorAction SilentlyContinue | Select-Object -First 1
  if (!$running) { throw }
  Write-Host "Digen Render is already running at $running"
  if (!$env:DIGEN_NO_BROWSER) { Start-Process $running }
  Start-Sleep -Seconds 3
  exit 0
}

# A window closed in the middle of an update can leave no program folder.
if (!(Test-Path -LiteralPath $serverEntry) -and (Test-Path -LiteralPath $previous)) {
  Restore-PreviousVersion
}
if (!(Test-Path -LiteralPath $serverEntry)) {
  throw "The app build is missing: $serverEntry"
}

# Pick an unused loopback port so this app can coexist with other local services.
$port = 3210
$portAvailable = $false
while ($port -le 3230) {
  $probe = $null
  try {
    $probe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
    $probe.Start()
    $portAvailable = $true
  }
  catch {
    $port++
  }
  finally {
    if ($null -ne $probe) { $probe.Stop() }
  }
  if ($portAvailable) { break }
}
if (!$portAvailable) {
  throw 'Could not find a free local port between 3210 and 3230.'
}

# Start from this package's blank defaults, not credentials or data paths that
# may have been configured globally on the computer.
foreach ($name in @('DIGEN_TOKEN', 'DIGEN_DATA_DIR', 'OUTPUT_DIR', 'SOURCE_DIR', 'DIGEN_API_BASE', 'IMG402_API_URL')) {
  Remove-Item "Env:$name" -ErrorAction SilentlyContinue
}

$env:NODE_ENV = 'production'
$env:NITRO_HOST = '127.0.0.1'
$env:HOST = '127.0.0.1'
$env:NITRO_PORT = [string]$port
$env:PORT = [string]$port
# Tells the app it was started by this launcher and may update itself.
$env:DIGEN_APP_ROOT = $root

$url = "http://127.0.0.1:$port"
$address = [System.Text.Encoding]::ASCII.GetBytes($url)
$lock.Write($address, 0, $address.Length)
$lock.Flush()
$opened = $false
try {
  while ($true) {
    $swapped = $false
    $updating = (Test-Path -LiteralPath $staged) -or (Test-Path -LiteralPath $pending)
    if ($updating) {
      Write-Host 'Installing the update...'
      try {
        if (Test-Path -LiteralPath $staged) {
          if (Test-Path -LiteralPath $pending) { Remove-Item -LiteralPath $pending -Recurse -Force }
          Move-Folder $staged $pending
        }
        Install-Update
      }
      catch {
        Write-Host "The update could not be installed: $_" -ForegroundColor Yellow
        Remove-Item -LiteralPath $staged -Recurse -Force -ErrorAction SilentlyContinue
        if (!(Test-Path -LiteralPath $app)) { Restore-PreviousVersion }
      }
    }

    $started = Start-Server
    # A newer download means the app did run, so it is not broken.
    if (!$started -and $swapped -and !(Test-Path -LiteralPath $staged) -and (Test-Path -LiteralPath $previous)) {
      Write-Host 'The new version did not start. Going back to the previous one.' -ForegroundColor Yellow
      Copy-Item -LiteralPath $stderr -Destination (Join-Path $root 'update-error.log') -Force
      Restore-PreviousVersion
      $started = Start-Server
    }
    # Removed only now, so an update cut short by closing the window is
    # finished or undone on the next start.
    if ($updating) {
      Remove-Item -LiteralPath $pending -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (!$started) {
      # The app may have stopped for an update before it was seen running.
      if (Test-Path -LiteralPath $staged) { continue }
      throw "The local server did not start. Check server-error.log in:`n$root"
    }

    if (!$opened) {
      $opened = $true
      if (!$env:DIGEN_NO_BROWSER) { Start-Process $url }
      Write-Host ''
      Write-Host 'Digen Render is open in your browser.' -ForegroundColor Green
      Write-Host "Local address: $url"
      Write-Host 'Keep this window open while using the app. Close it to stop the app.'
    }

    while (!$server.HasExited) {
      Start-Sleep -Seconds 1
    }
    # The app stops itself after downloading an update: install it and start again.
    if (!(Test-Path -LiteralPath $staged)) { break }
  }
  Write-Host 'The local app server has stopped.'
}
finally {
  Stop-Server
  $lock.Dispose()
}

Read-Host 'Press Enter to close this window' | Out-Null
