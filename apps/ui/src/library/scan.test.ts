import { expect, test } from "bun:test";
import { scanText } from "./scan";

const last = { finishedAt: 1_000_000, songs: 412, added: 3, removed: 1, unreadable: [] };

test("the scan line says how far a running scan is", () => {
  expect(scanText({ scanning: { found: 1 }, lastScan: last }, 0)).toBe(
    "Scanning… 1 song found so far",
  );
});

test("the scan line sums up the last scan, leaving out changes that did not happen", () => {
  expect(scanText({ scanning: null, lastScan: last }, 1_000_000)).toBe(
    "Scanned just now · 412 songs · 3 new · 1 gone",
  );
  const quiet = { ...last, added: 0, removed: 0 };
  expect(scanText({ scanning: null, lastScan: quiet }, 1_000_000)).toBe(
    "Scanned just now · 412 songs",
  );
});

test("before the first scan there is nothing to say", () => {
  expect(scanText({ scanning: null, lastScan: null }, 0)).toBe("");
});
