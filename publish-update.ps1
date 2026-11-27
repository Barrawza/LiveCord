<#
  publish-update.ps1 - makes the installer you just built available to your friends' installed apps.
  Run after build-windows.ps1:   powershell -ExecutionPolicy Bypass -File .\publish-update.ps1 -Notes "What's new"
  It copies the signed installer into the server's data\updates folder and writes latest.json there.
  Friends' apps check that feed (through the server address they are signed in to) and offer the update.
  Needs no server restart. Only updates with a HIGHER version number than the installed one are offered:
  bump the version first with   node client\scripts\bump-version.mjs 0.4.0   and rebuild.
#>
param(
    [string]$Notes = '',
    # Defaults to the server's data folder (DL_DATA, or server\data when started from the server folder).
    [string]$DataDir = $(if ($env:DL_DATA) { $env:DL_DATA } else { Join-Path $PSScriptRoot 'server\data' })
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

$conf = Get-Content (Join-Path $root 'client\src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json
$version = $conf.version
$bundle = Join-Path $root 'client\src-tauri\target\release\bundle\nsis'
$installer = Get-ChildItem $bundle -Filter "*_${version}_x64-setup.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $installer) { throw "No installer for version $version in $bundle. Run build-windows.ps1 first (and check the version number)." }
$sigFile = "$($installer.FullName).sig"
if (-not (Test-Path $sigFile)) {
    # Self-heal: sign the existing installer with the local update key instead of forcing a rebuild.
    $keyFile = Join-Path $root 'client\src-tauri\keys\updater.key'
    if (-not (Test-Path $keyFile)) { throw "No update key at $keyFile. Run build-windows.ps1 once (it creates the key), then rebuild." }
    Write-Host "No .sig next to the installer - signing it now..." -ForegroundColor Yellow
    Push-Location (Join-Path $root 'client')
    try { cmd /c "npx tauri signer sign -f ""$keyFile"" -p """" ""$($installer.FullName)""" } finally { Pop-Location }
    if (-not (Test-Path $sigFile)) { throw "Signing did not produce $sigFile. Read the error above (a wrong key or password is the usual cause)." }
}

$updates = Join-Path $DataDir 'updates'
New-Item -ItemType Directory -Force -Path $updates | Out-Null
$name = "LiveCord_${version}_x64-setup.exe"   # safe file name: letters, digits, . _ -
Copy-Item $installer.FullName (Join-Path $updates $name) -Force
Copy-Item $sigFile (Join-Path $updates "$name.sig") -Force

$feed = [ordered]@{
    version   = $version
    notes     = $Notes
    pub_date  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms = [ordered]@{
        'windows-x86_64' = [ordered]@{
            signature = (Get-Content $sigFile -Raw).Trim()
            # __BASE__ is replaced by the server with the address the app connected through.
            url       = "__BASE__/updates/$name"
        }
    }
}
$json = $feed | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText((Join-Path $updates 'latest.json'), $json, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "`nPublished version $version to $updates" -ForegroundColor Green
Write-Host "Installed apps will offer it on their next start (or via Settings > App > Check for updates)."
Write-Host "Updates only work when friends connect through an https:// address (your Cloudflare tunnel does)."
