#requires -Version 5.1
<#
.SYNOPSIS
  One-shot user-scope Flucto CLI installer for Windows.

.DESCRIPTION
  Installs a private Node.js 24 LTS runtime (downloaded from nodejs.org and
  verified against its official SHASUMS256.txt) directly into the install
  prefix, installs the bundled Flucto npm tarball under that prefix, creates
  isolated shims (flucto.cmd, fl.cmd) without exposing private node/npm on PATH,
  registers the user PATH without admin rights, and runs `flucto setup` +
  `flucto doctor` to provision yt-dlp and FFmpeg into a prefix-private bin
  directory. No system Node.js or npm is required.

.PARAMETER InstallDir
  Installation prefix (default: %LOCALAPPDATA%\Flucto\cli).

.PARAMETER NoProfile
  Skip user PATH registration; usable for isolated CI smoke tests.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1
  powershell -ExecutionPolicy Bypass -File install.ps1 -InstallDir D:\tools\flucto -NoProfile
#>
[CmdletBinding()]
param(
    [string]$InstallDir,
    [switch]$NoProfile
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# PowerShell 7 callers can pass a module path incompatible with Windows PowerShell.
# Load the built-in modules belonging to this interpreter, not an inherited newer edition.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility') -Force
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Archive') -Force

function Write-Info([string]$Message) { Write-Host "[flucto] $Message" }
function Fail([string]$Message) {
    Write-Host "[flucto] ERROR: $Message" -ForegroundColor Red
    exit 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$tarball = Get-ChildItem -Path $scriptDir -Filter '*.tgz' | Select-Object -First 1
if (-not $tarball) { Fail "No npm package tarball (*.tgz) found next to install.ps1 - this archive is incomplete." }

if (-not $InstallDir) {
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
    $InstallDir = Join-Path $base 'Flucto\cli'
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
# Node extracts straight into the prefix: InstallDir\node.exe + InstallDir\node_modules.
$nodeDir = $InstallDir
$nodeExe = Join-Path $InstallDir 'node.exe'
$binDir = Join-Path $InstallDir 'bin'
$shimDir = Join-Path $InstallDir 'shims'
$markerPath = Join-Path $InstallDir 'flucto-cli-install.json'

# Only x64 and ARM64 Windows hosts are supported.
$hostArch = $env:PROCESSOR_ARCHITEW6432
if (-not $hostArch) { $hostArch = $env:PROCESSOR_ARCHITECTURE }
$nodeArch = switch -Regex ($hostArch) {
    'ARM64' { 'arm64'; break }
    'AMD64' { 'x64'; break }
    default { Fail "Unsupported CPU architecture '$hostArch' - Flucto CLI requires x64 or ARM64." }
}

Write-Info "Installing Flucto CLI into $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
New-Item -ItemType Directory -Force -Path $shimDir | Out-Null

# --- Private Node.js 24 LTS runtime ------------------------------------------
if (Test-Path $nodeExe) {
    Write-Info "Private Node.js already present: $(& $nodeExe --version)"
} else {
    $indexUrl = 'https://nodejs.org/dist/latest-v24.x/'
    Write-Info "Resolving Node.js 24 LTS from $indexUrl"
    $shasums = (Invoke-WebRequest -Uri "${indexUrl}SHASUMS256.txt" -UseBasicParsing).Content
    $pattern = "^([0-9a-fA-F]{64})\s+(node-v24\.[0-9.]+-win-$([regex]::Escape($nodeArch))\.zip)\s*$"
    $line = $shasums -split "`r?`n" | Where-Object { $_ -match $pattern } | Select-Object -First 1
    if (-not $line) { Fail "No node-v24.*-win-$nodeArch.zip entry listed in $indexUrl SHASUMS256.txt" }
    if ($line -match $pattern) {
        $expectedHash = $Matches[1].ToLower()
        $fileName = $Matches[2].Trim()
    } else {
        Fail "Could not parse SHASUMS256.txt entry: $line"
    }

    $downloadDir = Join-Path ([System.IO.Path]::GetTempPath()) ("flucto-node-" + [System.Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $downloadDir | Out-Null
    try {
        $zipPath = Join-Path $downloadDir $fileName
        Write-Info "Downloading $fileName"
        Invoke-WebRequest -Uri "$indexUrl$fileName" -OutFile $zipPath -UseBasicParsing
        $actualHash = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLower()
        if ($actualHash -ne $expectedHash) {
            Fail "SHA256 mismatch for $fileName (expected $expectedHash, got $actualHash) - download aborted."
        }
        Write-Info "Checksum verified; extracting private runtime into $InstallDir"
        $stage = Join-Path $downloadDir 'extract'
        Expand-Archive -Path $zipPath -DestinationPath $stage -Force
        $unpacked = Get-ChildItem -Path $stage -Directory | Select-Object -First 1
        if (-not $unpacked) { Fail "Node archive did not contain a top-level directory" }
        Copy-Item -Path (Join-Path $unpacked.FullName '*') -Destination $InstallDir -Recurse -Force
    } finally {
        Remove-Item -Recurse -Force $downloadDir -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path $nodeExe)) { Fail "Node.js extraction failed - node.exe not found under $InstallDir." }
    Write-Info "Installed private Node.js $(& $nodeExe --version)"
}

$npmCli = Join-Path $nodeDir 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path $npmCli)) { Fail "npm CLI missing from private Node runtime: $npmCli" }

# --- Flucto CLI under the same user prefix ------------------------------------
# Suppress postinstall skill registration during npm install so the explicit
# registration step below runs exactly once.
Write-Info "Installing $($tarball.Name) with the private npm"
$callerSkipSkills = $env:FLUCTO_SKIP_AGENT_SKILLS
$env:FLUCTO_SKIP_AGENT_SKILLS = '1'
try {
    & $nodeExe $npmCli install -g --prefix $InstallDir --loglevel warn $tarball.FullName
    if ($LASTEXITCODE -ne 0) { Fail "npm install of $($tarball.Name) failed (exit $LASTEXITCODE)." }
} finally {
    if ($null -eq $callerSkipSkills) {
        Remove-Item Env:FLUCTO_SKIP_AGENT_SKILLS -ErrorAction SilentlyContinue
    } else {
        $env:FLUCTO_SKIP_AGENT_SKILLS = $callerSkipSkills
    }
}
# The CMD launchers work in restricted PowerShell without changing execution policy.
Remove-Item -LiteralPath (Join-Path $InstallDir 'flucto.ps1'), (Join-Path $InstallDir 'fl.ps1') -Force -ErrorAction SilentlyContinue

$cliEntry = Join-Path $InstallDir 'node_modules\flucto\dist-electron\cli\index.js'
if (-not (Test-Path $cliEntry)) { Fail "npm install did not produce $cliEntry" }

# Dedicated shims invoke the private node.exe directly without exposing private
# node/npm/ffmpeg/yt-dlp on the user's global PATH.
$shimBody = "@echo off`r`n`"%~dp0..\node.exe`" `"%~dp0..\node_modules\flucto\dist-electron\cli\index.js`" %*`r`n"
foreach ($cmd in @('flucto.cmd', 'fl.cmd')) {
    [System.IO.File]::WriteAllText((Join-Path $shimDir $cmd), $shimBody, [System.Text.Encoding]::ASCII)
}
$flucto = Join-Path $shimDir 'flucto.cmd'

$marker = @{
    fluctoCliPrivateInstall = $true
    version                 = $tarball.Name -replace '\.tgz$', '' -replace '^flucto-', ''
    prefix                  = $InstallDir
    binDir                  = $binDir
    shimDir                 = $shimDir
    nodeDir                 = $nodeDir
    platform                = 'win32'
    installedAt             = (Get-Date).ToUniversalTime().ToString('o')
}
[System.IO.File]::WriteAllText($markerPath, (($marker | ConvertTo-Json) + "`n"), [System.Text.UTF8Encoding]::new($false))

# --- User-scope PATH (no admin, shims only) -----------------------------------
$env:PATH = "$shimDir;$env:PATH"
$env:FLUCTO_BIN_DIR = $binDir
if (-not $NoProfile) {
    $normalizePath = {
        param([string]$p)
        if (-not $p) { return '' }
        return $p.Trim().TrimEnd('\').ToLowerInvariant()
    }
    $legacyEntries = @((& $normalizePath $InstallDir), (& $normalizePath $binDir))
    $targetNorm = & $normalizePath $shimDir
    $rawUserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = @()
    if ($rawUserPath) {
        foreach ($entry in ($rawUserPath -split ';')) {
            if (-not $entry.Trim()) { continue }
            $norm = & $normalizePath $entry
            if ($legacyEntries -contains $norm) { continue }
            $entries += $entry
        }
    }
    $alreadyPresent = $false
    foreach ($entry in $entries) {
        if ((& $normalizePath $entry) -eq $targetNorm) { $alreadyPresent = $true; break }
    }
    if (-not $alreadyPresent) {
        $entries = @($shimDir) + $entries
    }
    [Environment]::SetEnvironmentVariable('Path', ($entries -join ';'), 'User')
    Write-Info "Registered user PATH entry: $shimDir"
} else {
    Write-Info "NoProfile set - user PATH, profile and existing bin dirs left untouched."
}

# --- Provision and verify media binaries (prefix-private bin dir) -------------
Write-Info 'Provisioning yt-dlp and FFmpeg (flucto setup)'
& $flucto setup
if ($LASTEXITCODE -ne 0) { Fail "flucto setup failed (exit $LASTEXITCODE) - binaries were not provisioned." }

Write-Info 'Verifying install (flucto doctor --json)'
& $flucto doctor --json
if ($LASTEXITCODE -ne 0) { Fail "flucto doctor reported an unhealthy install (exit $LASTEXITCODE)." }

# Explicit registration also covers npm configurations that disable lifecycle hooks.
if ($env:FLUCTO_SKIP_AGENT_SKILLS -eq '1') {
    Write-Info 'Agent skill registration skipped (FLUCTO_SKIP_AGENT_SKILLS=1).'
} else {
    Write-Info 'Registering Flucto research skill (existing agent skills are preserved)'
    & $flucto skill install --agent all --skill flucto-media-research --if-missing
    if ($LASTEXITCODE -ne 0) {
        Write-Info 'WARNING: Agent skill registration incomplete. Retry: flucto skill install --agent all --skill flucto-media-research --if-missing'
    }
}

Write-Info "Done. Installed command: $flucto"
if (-not $NoProfile) {
    Write-Info 'Open a new terminal (or refresh PATH) and run: flucto doctor'
} else {
    Write-Info "For this shell only: `$env:PATH = `"$shimDir;`$env:PATH`""
}
