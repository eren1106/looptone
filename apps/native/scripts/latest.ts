// Write latest.json, which tells the desktop apps of a new release (src-tauri/src/updates.rs):
//   bun run apps/native/scripts/latest.ts <folder with the release's files> <owner/repo> <tag>
// Each file's signature lies beside it, in a .sig file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILES = {
  "windows-x86_64": "Looptone-Setup.exe",
  "darwin-aarch64": "Looptone.app.tar.gz",
};

const [folder, repo, tag] = process.argv.slice(2);
if (!folder || !repo || !tag) {
  console.error("usage: bun run latest.ts <folder> <owner/repo> <tag>");
  process.exit(1);
}

const platforms: Record<string, { url: string; signature: string }> = {};
for (const [system, file] of Object.entries(FILES)) {
  const signature = join(folder, `${file}.sig`);
  if (!existsSync(join(folder, file)) || !existsSync(signature)) {
    console.error(`${file} or its signature is missing: is TAURI_SIGNING_PRIVATE_KEY set?`);
    process.exit(1);
  }
  platforms[system] = {
    url: `https://github.com/${repo}/releases/download/${tag}/${file}`,
    signature: readFileSync(signature, "utf8").trim(),
  };
}
const latest = { version: tag.replace(/^v/, ""), pub_date: new Date().toISOString(), platforms };
writeFileSync(join(folder, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
