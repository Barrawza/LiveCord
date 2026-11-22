<#
  build-windows.ps1 - builds the server and the desktop client installer on Windows.
  Run from the project root:  powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
  Requires: Rust (MSVC), Visual Studio Build Tools (C++), Node.js LTS, WebView2 runtime.
  NOTE: written on Linux and not yet run on Windows. Read its output; it stops at the first error.
#>
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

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
    Step 'Server tests'          { cargo test }
    Step 'Server release build'  { cargo build --release }
} finally { Pop-Location }

Push-Location (Join-Path $root 'client')
try {
    Step 'Client dependencies'   { npm ci }
    Step 'Client unit tests'     { npm test }
    Step 'Installer build'       { npm run tauri build }
} finally { Pop-Location }

$installer = Get-ChildItem (Join-Path $root 'client\src-tauri\target\release\bundle\nsis') -Filter '*-setup.exe' | Select-Object -First 1
if (-not $installer) { throw 'Build finished but no *-setup.exe was found.' }
$hash = (Get-FileHash $installer.FullName -Algorithm SHA256).Hash
Write-Host "`nInstaller : $($installer.FullName)"
Write-Host ("Size      : {0:N1} MB" -f ($installer.Length / 1MB))
Write-Host "SHA-256   : $hash"
Write-Host "Server    : $(Join-Path $root 'server\target\release\discord-lite-server.exe')"
