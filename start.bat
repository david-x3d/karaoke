@echo off
setlocal
set "KARAOKE_SCRIPT_PATH=%~f0"
set "KARAOKE_SCRIPT_DIR=%~dp0"
set "KARAOKE_ACTION=%~1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$raw = Get-Content -LiteralPath $env:KARAOKE_SCRIPT_PATH -Raw; $parts = $raw -split '(?m)^#__KARAOKE_PS__\r?\n', 2; if ($parts.Count -lt 2) { throw 'Launcher payload missing.' }; & ([ScriptBlock]::Create($parts[1]))"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
#__KARAOKE_PS__
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$appDir = $env:KARAOKE_SCRIPT_DIR.TrimEnd('\', '/')
Set-Location -LiteralPath $appDir

$action = if ($env:KARAOKE_ACTION) { $env:KARAOKE_ACTION.Trim().ToLowerInvariant() } else { 'start' }
$port = if ($env:PORT) { $env:PORT } else { '8888' }
$hostAddr = if ($env:HOST) { $env:HOST } else { '127.0.0.1' }
$guestPort = if ($env:KARAOKE_GUEST_PORT) { $env:KARAOKE_GUEST_PORT } else { '8889' }
$localUrl = "http://${hostAddr}:${port}"
$guestListener = "http://127.0.0.1:${guestPort}"
$header = @{ 'X-Karaoke' = '1' }
$dataDir = Join-Path $appDir 'data'
$serverPidFile = Join-Path $dataDir 'server.pid'
$tunnelPidFile = Join-Path $dataDir 'cloudflared.pid'
$tunnel = $null
$server = $null

function Get-Response($Url, $Headers = @{}) {
    try {
        Invoke-WebRequest -Uri $Url -Headers $Headers -UseBasicParsing -TimeoutSec 3
    } catch {
        $null
    }
}

function Stop-PidFile($Path) {
    if (!(Test-Path -LiteralPath $Path)) { return }
    $raw = (Get-Content -LiteralPath $Path -Raw -ErrorAction SilentlyContinue)
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($raw -and $raw.Trim() -match '^\d+$') {
        $pidVal = [int]$raw.Trim()
        $proc = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
        if ($proc) {
            Stop-Process -Id $pidVal -Force -ErrorAction SilentlyContinue
            try { $proc.WaitForExit(3000) | Out-Null } catch {}
        }
    }
}

function Stop-Karaoke {
    Stop-PidFile $serverPidFile
    Stop-PidFile $tunnelPidFile
    try {
        $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'server\.mjs') -or
            ($_.Name -eq 'cloudflared.exe' -and $_.CommandLine -match [regex]::Escape($guestListener))
        }
        foreach ($p in $procs) {
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
    } catch {}
    Start-Sleep -Milliseconds 300
}

function Find-Node {
    foreach ($bundled in @(
        (Join-Path $appDir 'tools\node\node.exe'),
        (Join-Path $appDir 'node\node.exe'),
        (Join-Path (Split-Path -Parent $appDir) 'windows-tools\node\node.exe')
    )) {
        if (Test-Path -LiteralPath $bundled) { return $bundled }
    }
    $cmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($dir in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, (Join-Path $env:LOCALAPPDATA 'Programs'))) {
        if ($dir) {
            $candidate = Join-Path $dir 'nodejs\node.exe'
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
    }
    throw 'Node.js (>= 18) was not found. Install it from https://nodejs.org, then double-click start.bat again.'
}

function Find-Npm($nodePath) {
    $sibling = Join-Path (Split-Path -Parent $nodePath) 'npm.cmd'
    if (Test-Path -LiteralPath $sibling) { return $sibling }
    $cmd = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    throw 'npm.cmd was not found alongside Node.js. Reinstall Node.js from https://nodejs.org.'
}

function Find-Browser {
    $chrome = Get-Command chrome.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($chrome) { return @{ Path = $chrome.Source; Args = @('--new-window', $localUrl) } }

    foreach ($directory in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ($directory) {
            $candidate = Join-Path $directory 'Google\Chrome\Application\chrome.exe'
            if (Test-Path -LiteralPath $candidate) { return @{ Path = $candidate; Args = @('--new-window', $localUrl) } }
        }
    }

    $appPaths = 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
    foreach ($hive in @('Registry::HKEY_CURRENT_USER', 'Registry::HKEY_LOCAL_MACHINE')) {
        $key = Get-Item -LiteralPath "$hive\$appPaths" -ErrorAction SilentlyContinue
        if ($key) {
            $candidate = $key.GetValue('')
            if ($candidate -and (Test-Path -LiteralPath $candidate)) { return @{ Path = $candidate; Args = @('--new-window', $localUrl) } }
        }
    }

    foreach ($directory in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
        if ($directory) {
            $candidate = Join-Path $directory 'Microsoft\Edge\Application\msedge.exe'
            if (Test-Path -LiteralPath $candidate) { return @{ Path = $candidate; Args = @('--new-window', $localUrl) } }
        }
    }

    return @{ Path = $localUrl; Args = @() }
}

function Get-Cloudflared {
    foreach ($bundled in @(
        (Join-Path $appDir 'tools\cloudflared.exe'),
        (Join-Path $appDir 'tools\cloudflared-windows-amd64.exe'),
        (Join-Path $appDir 'cloudflared.exe'),
        (Join-Path (Split-Path -Parent $appDir) 'windows-tools\cloudflared-windows-amd64.exe')
    )) {
        if (Test-Path -LiteralPath $bundled) { return $bundled }
    }
    $command = Get-Command cloudflared.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }

    $toolFolder = Join-Path $env:LOCALAPPDATA 'Karaoke\bin'
    $program = Join-Path $toolFolder 'cloudflared.exe'
    if (Test-Path -LiteralPath $program) { return $program }

    $architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $assetName = if ($architecture -eq 'x86') { 'cloudflared-windows-386.exe' } else { 'cloudflared-windows-amd64.exe' }
    Write-Host "Downloading cloudflared ($assetName) from Cloudflare..."
    $ProgressPreference = 'SilentlyContinue'
    $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest' -Headers @{ 'User-Agent' = 'karaoke-launcher' } -UseBasicParsing -TimeoutSec 30
    $asset = $release.assets | Where-Object name -eq $assetName | Select-Object -First 1
    if (!$asset -or $asset.digest -notmatch '^sha256:([a-f0-9]{64})$') {
        throw 'Cloudflare did not provide a SHA-256 checksum for the Windows download.'
    }
    $expectedHash = $Matches[1].ToUpperInvariant()

    New-Item -Path $toolFolder -ItemType Directory -Force | Out-Null
    $download = "$program.$PID.tmp"
    try {
        Invoke-WebRequest -Uri $asset.browser_download_url -UseBasicParsing -TimeoutSec 120 -OutFile $download
        if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash.ToUpperInvariant() -ne $expectedHash) {
            throw 'The cloudflared download did not match its SHA-256 checksum.'
        }
        Move-Item -LiteralPath $download -Destination $program -Force
    } finally {
        Remove-Item -LiteralPath $download -Force -ErrorAction SilentlyContinue
    }
    return $program
}

function Get-GuestInfo {
    $response = Get-Response "$localUrl/api/guest-host" $header
    if ($response -and $response.Headers['Content-Type'] -like 'application/json*') {
        try { return ($response.Content | ConvertFrom-Json) } catch { return $null }
    }
    return $null
}

function Test-FullyHealthy {
    if (!(Get-Response "$localUrl/api/health")) { return $false }
    if (!(Get-Response "$localUrl/")) { return $false }
    $info = Get-GuestInfo
    if (!$info -or !$info.directUrl) { return $false }
    if (!(Get-Response $info.directUrl)) { return $false }
    return $true
}

try {
    if ($action -in @('stop', '--stop', '/stop')) {
        Stop-Karaoke
        Write-Host 'Karaoke stopped.'
        exit 0
    }
    if ($action -notin @('start', '--start', 'restart', '--restart', '/restart')) {
        throw 'Usage: start.bat [start|restart|stop]'
    }

    $nodePath = Find-Node

    if ($action -in @('restart', '--restart', '/restart')) {
        Write-Host 'Restarting Karaoke...'
        Stop-Karaoke
    }

    if (!(Test-FullyHealthy)) {
        if ((Get-Response "$localUrl/api/health") -or (Test-Path -LiteralPath $serverPidFile) -or (Test-Path -LiteralPath $tunnelPidFile)) {
            Write-Host 'Stopping stale Karaoke instance...'
            Stop-Karaoke
        }

        if (!(Test-Path -LiteralPath 'node_modules/qrcode/package.json')) {
            $npmPath = Find-Npm $nodePath
            Write-Host 'Installing Karaoke dependencies...'
            & $npmPath ci --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) {
                & $npmPath install --no-audit --no-fund
                if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
            }
        }

        New-Item -Path $dataDir -ItemType Directory -Force | Out-Null

        $tunnelUrl = $env:KARAOKE_GUEST_URL
        if (!$tunnelUrl) {
            $cloudflared = Get-Cloudflared
            $tunnelLog = Join-Path $dataDir 'cloudflared.log'
            $tunnelOutLog = Join-Path $dataDir 'cloudflared-out.log'
            Remove-Item -LiteralPath $tunnelLog, $tunnelOutLog -Force -ErrorAction SilentlyContinue

            Write-Host 'Starting the guest HTTPS tunnel...'
            $tunnel = Start-Process -FilePath $cloudflared -ArgumentList @('tunnel', '--no-autoupdate', '--url', $guestListener) -WindowStyle Hidden -PassThru `
                -RedirectStandardError $tunnelLog -RedirectStandardOutput $tunnelOutLog
            Set-Content -LiteralPath $tunnelPidFile -Value $tunnel.Id -Encoding Ascii

            $deadline = (Get-Date).AddSeconds(45)
            while ((Get-Date) -lt $deadline -and !$tunnel.HasExited) {
                $output = Get-Content -LiteralPath $tunnelLog -Raw -ErrorAction SilentlyContinue
                if ($output -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
                    $tunnelUrl = $Matches[0]
                    break
                }
                Start-Sleep -Milliseconds 500
            }
            if (!$tunnelUrl) { throw 'No tunnel address received. See data\cloudflared.log.' }
        }

        $env:KARAOKE_GUEST_URL = $tunnelUrl
        $env:KARAOKE_GUEST_PORT = $guestPort
        $env:PORT = $port
        $env:HOST = $hostAddr
        Write-Host "Starting Karaoke server ($tunnelUrl)..."
        $server = Start-Process -FilePath $nodePath -ArgumentList 'server.mjs' -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $dataDir 'server.log') -RedirectStandardError (Join-Path $dataDir 'server-error.log')
        Set-Content -LiteralPath $serverPidFile -Value $server.Id -Encoding Ascii

        $deadline = (Get-Date).AddSeconds(45)
        $online = $false
        while ((Get-Date) -lt $deadline -and !$server.HasExited -and (!$tunnel -or !$tunnel.HasExited)) {
            if (Test-FullyHealthy) {
                $online = $true
                break
            }
            Start-Sleep -Milliseconds 500
        }
        if (!$online) { throw 'Karaoke did not come online. See data\server-error.log and data\cloudflared.log.' }
    }

    $guestInfo = Get-GuestInfo
    $browser = Find-Browser
    if ($browser.Args.Count -gt 0) {
        Start-Process -FilePath $browser.Path -ArgumentList $browser.Args
    } else {
        Start-Process $browser.Path
    }
    Write-Host "Karaoke is running at: $localUrl"
    if ($guestInfo -and $guestInfo.url) {
        Write-Host "Guest request page:    $($guestInfo.url)"
    }
    Write-Host 'Restart: start.bat restart  |  Stop: start.bat stop'
} catch {
    foreach ($process in @($server, $tunnel)) {
        if ($process -and !$process.HasExited) {
            Stop-Process -InputObject $process -Force -ErrorAction SilentlyContinue
        }
    }
    if ($server) { Remove-Item -LiteralPath $serverPidFile -Force -ErrorAction SilentlyContinue }
    if ($tunnel) { Remove-Item -LiteralPath $tunnelPidFile -Force -ErrorAction SilentlyContinue }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
