// Makes sure an update-signing key exists and that its public half is in tauri.conf.json.
// The private key (src-tauri/keys/updater.key) never leaves this PC: it signs every installer you
// publish, and installed apps only accept updates signed with it. BACK IT UP: if it is lost, friends
// have to reinstall once to get a new key.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const client = join(dirname(fileURLToPath(import.meta.url)), "..");
const keys = join(client, "src-tauri", "keys");
const priv = join(keys, "updater.key");
const pub = join(keys, "updater.key.pub");
const conf = join(client, "src-tauri", "tauri.conf.json");
// The PUBLIC half, committed to git so the GitHub release workflow (which never sees your private
// key's file, only the secret) embeds the same key your installed apps already trust.
const committedPub = join(client, "src-tauri", "updater.pub");

const haveKeyPair = existsSync(priv) && existsSync(pub);
if (!haveKeyPair && (process.env.CI || existsSync(committedPub))) {
  if (!existsSync(committedPub)) {
    console.error("client/src-tauri/updater.pub is missing. On your PC run: node client/scripts/prepare-updater.mjs, then commit that file.");
    process.exit(1);
  }
  const key = readFileSync(committedPub, "utf8").trim();
  const json = JSON.parse(readFileSync(conf, "utf8"));
  json.plugins ??= {};
  json.plugins.updater ??= {};
  json.plugins.updater.pubkey = key;
  writeFileSync(conf, JSON.stringify(json, null, 2) + "\n");
  console.log("Using the committed public update key (updater.pub).");
  process.exit(0);
}

if (!haveKeyPair) {
  mkdirSync(keys, { recursive: true });
  console.log("Creating the update-signing key (first build only)...");
  const r = spawnSync("npx", ["tauri", "signer", "generate", "--ci", "-w", priv], { cwd: client, stdio: "inherit", shell: true });
  if (r.status !== 0 || !existsSync(pub)) {
    console.error("Could not create the signing key.");
    process.exit(1);
  }
  console.log(`\nIMPORTANT: back up ${priv}\nWithout it you cannot publish updates that existing installs will accept.\n`);
}

const pubkey = readFileSync(pub, "utf8").trim();
writeFileSync(committedPub, pubkey + "\n");
const json = JSON.parse(readFileSync(conf, "utf8"));
json.plugins ??= {};
json.plugins.updater ??= {};
if (json.plugins.updater.pubkey !== pubkey) {
  json.plugins.updater.pubkey = pubkey;
  writeFileSync(conf, JSON.stringify(json, null, 2) + "\n");
  console.log("Public update key written to tauri.conf.json");
} else {
  console.log("Update key already in place.");
}
