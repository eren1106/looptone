import { expect, test } from "bun:test";
import { withoutPropertyEscapes } from "./build-node";

test("property escapes become ranges that match the same text", async () => {
  const code = await withoutPropertyEscapes(String.raw`const words=/[^\p{L}\p{N}]+/gu;`);
  expect(code).not.toContain("\\p{");
  // The rewritten pattern, out of the rewritten code.
  const [, source = "", flags = ""] = code.match(/=\/(.+)\/([a-z]*);?$/) ?? [];
  const rewritten = new RegExp(source, flags);
  for (const text of ["Mock Song (Live) – 2024", "Ünïcødé ü", "歌 曲 ١٢٣", "Мок Песня!!"])
    expect(text.replace(rewritten, " ")).toBe(text.replace(/[^\p{L}\p{N}]+/gu, " "));
});
