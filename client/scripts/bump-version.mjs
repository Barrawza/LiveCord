// Usage: node scripts/bump-version.mjs 0.3.0
// Sets the app version everywhere it lives (package.json, tauri.conf.json, Cargo.toml).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("Usage: node scripts/bump-version.mjs <major.minor.patch>   e.g. 0.3.0");
  process.exit(1);
}
const client = join(dirname(fileURLToPath(import.meta.url)), "..");

function editJson(path) {
  const j = JSON.parse(readFileSync(path, "utf8"));
  j.version = version;
  writeFileSync(path, JSON.stringify(j, null, 2) + "\n");
}
editJson(join(client, "package.json"));
editJson(join(client, "src-tauri", "tauri.conf.json"));

const cargo = join(client, "src-tauri", "Cargo.toml");
const text = readFileSync(cargo, "utf8");
const next = text.replace(/^version = "[^"]*"/m, `version = "${version}"`);
if (next === text && !text.includes(`version = "${version}"`)) throw new Error("Cargo.toml version line not found");
writeFileSync(cargo, next);
console.log(`Version set to ${version} (package.json, tauri.conf.json, Cargo.toml).`);
