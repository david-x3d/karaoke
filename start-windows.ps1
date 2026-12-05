$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Set-Location -LiteralPath $PSScriptRoot

$localUrl = 'http://127.0.0.1:8888'
$guestListener = 'http://127.0.0.1:8889'
$header = @{ 'X-Karaoke' = '1' }
$tunnel = $null
$server = $null
$guestPage = $null

function Get-Response($Url, $Headers = @{}) {
    try {
        Invoke-WebRequest -Uri $Url -Headers $Headers -UseBasicParsing -TimeoutSec 3
    } catch {
        # The listener or tunnel may still be starting.
    }
}

function Find-Chrome {
    $chrome = Get-Command chrome.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($chrome) { return $chrome.Source }

    foreach ($directory in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ($directory) {
            $candidate = Join-Path $directory 'Google\Chrome\Application\chrome.exe'
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
    }

    $appPaths = 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
    foreach ($hive in @('Registry::HKEY_CURRENT_USER', 'Registry::HKEY_LOCAL_MACHINE')) {
        $key = Get-Item -LiteralPath "$hive\$appPaths" -ErrorAction SilentlyContinue
        if ($key) {
            $candidate = $key.GetValue('')
            if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
        }
    }
    throw 'Google Chrome was not found. Install Chrome, then run start.bat again.'
}

function Get-Cloudflared {
    $command = Get-Command cloudflared.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }

    $toolFolder = Join-Path $env:LOCALAPPDATA 'Karaoke\bin'
    $program = Join-Path $toolFolder 'cloudflared.exe'
    if (Test-Path -LiteralPath $program) { return $program }

    $architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $assetName = if ($architecture -eq 'x86') { 'cloudflared-windows-386.exe' } else { 'cloudflared-windows-amd64.exe' }
    Write-Host 'Downloading cloudflared from Cloudflare...'
    $ProgressPreference = 'SilentlyContinue'
    $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest' -UseBasicParsing -TimeoutSec 30
    $asset = $release.assets | Where-Object name -eq $assetName | Select-Object -First 1
    if (!$asset -or $asset.digest -notmatch '^sha256:([a-f0-9]{64})$') {
        throw 'Cloudflare did not provide a SHA-256 checksum for the Windows download.'
    }
    $expectedHash = $Matches[1]

    New-Item -Path $toolFolder -ItemType Directory -Force | Out-Null
    $download = "$program.$PID.tmp"
    try {
        Invoke-WebRequest -Uri $asset.browser_download_url -UseBasicParsing -TimeoutSec 120 -OutFile $download
        if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $expectedHash) {
            throw 'The cloudflared download did not match its SHA-256 checksum.'
        }
        Move-Item -LiteralPath $download -Destination $program -Force
    } finally {
        Remove-Item -LiteralPath $download -Force -ErrorAction SilentlyContinue
    }
    return $program
}

function Get-GuestPage {
    $response = Get-Response "$localUrl/api/guest-host" $header
    if ($response -and $response.Headers['Content-Type'] -like 'application/json*') {
        ($response.Content | ConvertFrom-Json).directUrl
    }
}

try {
    $chrome = Find-Chrome
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if (!$node) { throw 'Install Node.js from https://nodejs.org, then run start.bat again.' }

    if (Get-Response "$localUrl/api/health") {
        if (!(Get-Response "$localUrl/")) {
            throw 'The old Karaoke server is running but its app files are unavailable. Stop it and run start.bat again.'
        }
        $guestPage = Get-GuestPage
        if (!$guestPage -or !(Get-Response $guestPage)) {
            throw 'Karaoke is already running without a reachable tunnel. Stop the old Karaoke server and run start.bat again.'
        }
    } else {
        if (!(Test-Path -LiteralPath 'node_modules/qrcode/package.json')) {
            Write-Host 'Installing Karaoke dependencies...'
            & npm.cmd ci
            if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
        }
        $cloudflared = Get-Cloudflared
        $data = (New-Item -Path 'data' -ItemType Directory -Force).FullName
        $tunnelLog = Join-Path $data 'cloudflared.log'

        Write-Host 'Starting the guest HTTPS tunnel...'
        $tunnel = Start-Process -FilePath $cloudflared -ArgumentList @('tunnel', '--no-autoupdate', '--url', $guestListener) -WindowStyle Hidden -PassThru `
            -RedirectStandardError $tunnelLog -RedirectStandardOutput (Join-Path $data 'cloudflared-out.log')
        $deadline = (Get-Date).AddSeconds(45)
        $tunnelUrl = $null
        while ((Get-Date) -lt $deadline -and !$tunnel.HasExited) {
            $output = Get-Content -LiteralPath $tunnelLog -Raw -ErrorAction SilentlyContinue
            if ($output -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
                $tunnelUrl = $Matches[0]
                break
            }
            Start-Sleep -Milliseconds 500
        }
        if (!$tunnelUrl) { throw 'No tunnel address received. See data\cloudflared.log.' }

        $env:KARAOKE_GUEST_URL = $tunnelUrl
        $env:KARAOKE_GUEST_PORT = '8889'
        $env:PORT = '8888'
        $env:HOST = '127.0.0.1'
        Write-Host "Starting Karaoke with $tunnelUrl"
        $server = Start-Process -FilePath $node.Source -ArgumentList 'server.mjs' -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $data 'server.log') -RedirectStandardError (Join-Path $data 'server-error.log')

        $deadline = (Get-Date).AddSeconds(45)
        $online = $false
        while ((Get-Date) -lt $deadline -and !$server.HasExited -and !$tunnel.HasExited) {
            if (!$guestPage) { $guestPage = Get-GuestPage }
            if ($guestPage -and (Get-Response "$localUrl/") -and (Get-Response $guestPage)) {
                $online = $true
                break
            }
            Start-Sleep -Milliseconds 500
        }
        if (!$online) { throw 'The guest page did not come online. See data\server-error.log and data\cloudflared.log.' }
    }

    Start-Process -FilePath $chrome -ArgumentList @('--new-window', $localUrl)
} catch {
    foreach ($process in @($server, $tunnel)) {
        if ($process -and !$process.HasExited) {
            Stop-Process -InputObject $process -ErrorAction SilentlyContinue
        }
    }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
