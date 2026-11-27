# Releasing LiveCord on GitHub

How it works: you push a tag like `v0.4.1`. GitHub's Windows machine builds the installer, **signs it with
your update key** (stored as an encrypted GitHub *secret*, never in the code), and publishes a Release with
`LiveCord_x.y.z_x64-setup.exe`, its signature, `latest.json` and `discord-lite-server.exe`.
Apps built this way check `https://github.com/<you>/<repo>/releases/latest/download/latest.json` for updates
(in addition to your own server's feed) and install the newest signed version.

The repository must be **public** so friends' apps can download releases without logging in.

## One-time setup (PowerShell, in the project folder)

```powershell
# 1. Install and log in to the GitHub CLI (a browser window opens; you never type a token into a file)
winget install GitHub.cli
gh auth login

# 2. Make sure the update key exists and write its PUBLIC half to client\src-tauri\updater.pub
node client\scripts\prepare-updater.mjs

# 3. Back up the PRIVATE key somewhere safe (USB / password manager). Lose it = friends must reinstall once.
#    client\src-tauri\keys\updater.key   <- never commit or share this file (it is git-ignored)

# 4. Create the public repository and upload the code (pick your own repo name)
git add -A
git commit -m "Prepare GitHub releases"
gh repo create livecord --public --source . --remote origin --push

# 5. Give GitHub the private key as an encrypted secret. It is sent straight from the file; nothing is printed.
Get-Content client\src-tauri\keys\updater.key -Raw | gh secret set TAURI_SIGNING_PRIVATE_KEY
# The key was made without a password, so no password secret is needed.
```

Check: `gh secret list` shows `TAURI_SIGNING_PRIVATE_KEY`, and `git ls-files | findstr updater.key` shows only
`updater.pub` (the public key), never `updater.key`.

## Every release

```powershell
node client\scripts\bump-version.mjs 0.4.1      # new version number (must be higher than the last)
git add -A
git commit -m "LiveCord 0.4.1"
git tag v0.4.1
git push origin main --tags
```

Watch it build: `gh run watch` (about 10-15 minutes the first time, faster later). When it is green,
the Release is at `gh release view v0.4.1 --web`. Installed apps offer the update under Settings > App.

## If something fails

- "TAURI_SIGNING_PRIVATE_KEY is not set": redo step 5.
- "updater.pub is missing": redo step 2, then commit `client\src-tauri\updater.pub` and push.
- "Tag does not match app version": use `bump-version.mjs` before tagging, and tag `v` + the same number.
- Signing error mentioning a password: if you ever made the key with a password, also run
  `gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
- Re-run a failed build: `gh run rerun --failed`. To redo a tag: `gh release delete v0.4.1 --cleanup-tag -y`, then tag again.

## Notes

- The first GitHub-built installer must be installed once by hand; after that, updates are automatic.
- Keep using `publish-update.ps1` if you also want your own server to host updates (both feeds are checked, the newest wins).
- `.github/workflows/ci.yml` runs the server and client tests on every push.
