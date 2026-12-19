// Build the server for Node (dist/node/server.mjs), which the Android app runs.
// Run: bun run --cwd apps/server build:node
//
// The Android app's Node (nodejs-mobile) is built without ICU, Unicode's character data, so its
// regular expressions don't know Unicode property escapes like \p{L} ("any letter"), and a
// bundle with one fails to load. The build rewrites them into the character ranges they stand
// for, which work everywhere. src/noIntl.ts covers the other thing such a Node lacks, `Intl`.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { transformAsync } from "@babel/core";
import unicodePropertyRegex from "@babel/plugin-transform-unicode-property-regex";

const out = "dist/node/server.mjs";

/** `code` with every \p{…} and \P{…} in its regular expressions spelled out as ranges. */
export async function withoutPropertyEscapes(code: string): Promise<string> {
  const result = await transformAsync(code, {
    babelrc: false,
    configFile: false,
    compact: true,
    comments: false,
    sourceType: "module",
    plugins: [unicodePropertyRegex],
  });
  if (!result?.code) throw new Error("Babel returned no code");
  return result.code;
}

if (import.meta.main) {
  const built = await Bun.build({ entrypoints: ["src/index.ts"], target: "node", minify: true });
  if (!built.success) {
    for (const log of built.logs) console.error(log);
    process.exit(1);
  }
  const [bundle] = built.outputs;
  if (!bundle) throw new Error("bun build wrote nothing");
  const code = await withoutPropertyEscapes(await bundle.text());
  // A pattern Babel can't see, such as one built from a string at run time, would still fail.
  const left = code.match(/\\[pP]\{[^}]*\}/);
  if (left) throw new Error(`${out} still has ${left[0]}, which nodejs-mobile can't run`);
  mkdirSync(dirname(out), { recursive: true });
  await Bun.write(out, code);
  console.log(`${out}: ${(code.length / 1e6).toFixed(1)} MB`);
}
