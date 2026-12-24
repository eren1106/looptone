import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileWriter } from "./files";
import { removeTemps, tempDir } from "./testing";

afterEach(removeTemps);

test("a file written faster than the disk takes it is whole, and leaves no listeners behind", async () => {
  // The runtime warns once 11 listeners pile up on one file.
  const warnings: string[] = [];
  const note = (warning: Error) => warnings.push(warning.name);
  process.on("warning", note);
  try {
    const path = join(tempDir(), "big");
    const writer = fileWriter(path);
    const chunk = new Uint8Array(100_000).fill(7);
    for (let i = 0; i < 30; i++) await writer.write(chunk);
    await writer.end();
    expect(readFileSync(path).equals(Buffer.alloc(3_000_000, 7))).toBe(true);
    await Bun.sleep(0);
    expect(warnings).toEqual([]);
  } finally {
    process.off("warning", note);
  }
});
