<#
  build-windows.ps1 - builds the server and the desktop client installer on Windows.
  Run from the project root:  powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
  Requires: Rust (MSVC), Visual Studio Build Tools (C++), Node.js LTS, WebView2 runtime.
  Options:  -SkipTests   skip the server/client test steps (faster rebuilds)
  NOTE: written on Linux. Read its output; it stops at the first error.
#>
param([switch]$SkipTests)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

# A running server locks its .exe, so cargo cannot rebuild it. Say so instead of failing halfway.
if (Get-Process -Name 'discord-lite-server' -ErrorAction SilentlyContinue) {
    throw "discord-lite-server.exe is running. Stop it first (Ctrl+C in its window, or: Stop-Process -Name discord-lite-server), then run this again."
}

function Step($label, [scriptblock]$cmd) {
    Write-Host "`n== $label" -ForegroundColor Cyan
    & $cmd
    if ($LASTEXITCODE -ne 0) { throw "$label failed (exit code $LASTEXITCODE)" }
}

foreach ($tool in 'cargo', 'node', 'npm') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "'$tool' was not found on PATH. Install it first (see README, 'Build on Windows')."
    }
}

Push-Location (Join-Path $root 'server')
try {
    if (-not $SkipTests) { Step 'Server tests' { cargo test } }
    Step 'Server release build'  { cargo build --release }
} finally { Pop-Location }

Push-Location (Join-Path $root 'client')
try {
    Step 'Client dependencies'   { npm ci }
    if (-not $SkipTests) { Step 'Client unit tests' { npm test } }
    Step 'Update signing key'    { node scripts/prepare-updater.mjs }
    # The installer is signed so installed apps can verify updates; the key stays in client\src-tauri\keys.
    # Tauri reads the key itself (not a path) from TAURI_SIGNING_PRIVATE_KEY. The key has an empty
    # password; an empty env var is deleted by PowerShell, so a single space is not used either:
    # the signing step below (explicit, with -p "") is what guarantees the .sig file exists.
    $keyFile = Join-Path $root 'client\src-tauri\keys\updater.key'
    $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content $keyFile -Raw)
    $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $keyFile
    Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    Step 'Installer build'       { npm run tauri build }
} finally { Pop-Location }

$installer = Get-ChildItem (Join-Path $root 'client\src-tauri\target\release\bundle\nsis') -Filter '*-setup.exe' | Select-Object -First 1
if (-not $installer) { throw 'Build finished but no *-setup.exe was found.' }
$sig = "$($installer.FullName).sig"
if (-not (Test-Path $sig)) {
    Write-Host "`n== Signing the installer (Tauri did not write a .sig itself)" -ForegroundColor Cyan
    Push-Location (Join-Path $root 'client')
    try { $k = Join-Path $root 'client\src-tauri\keys\updater.key'; cmd /c "npx tauri signer sign -f ""$k"" -p """" ""$($installer.FullName)""" } finally { Pop-Location }
    if (-not (Test-Path $sig)) { throw 'Signing failed: no .sig was produced. See the message above.' }
}
Write-Host "Signature : $sig"
$hash = (Get-FileHash $installer.FullName -Algorithm SHA256).Hash
Write-Host "`nInstaller : $($installer.FullName)"
Write-Host ("Size      : {0:N1} MB" -f ($installer.Length / 1MB))
Write-Host "SHA-256   : $hash"
Write-Host "Server    : $(Join-Path $root 'server\target\release\discord-lite-server.exe')"
