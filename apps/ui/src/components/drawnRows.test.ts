import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { piecesOf, rowsNear } from "./drawnRows";

const PITCH = 56;

test("every row on the screen is drawn, wherever a list is scrolled to", () => {
  fc.assert(
    fc.property(
      fc.nat(20_000),
      fc.integer({ min: -2_000, max: 1_200_000 }),
      fc.integer({ min: 1, max: 3_000 }),
      (count, top, height) => {
        const near = rowsNear(top, top + height, PITCH);
        const drawn = new Set(
          piecesOf(count, near, []).flatMap((p) => ("row" in p ? [p.row] : [])),
        );
        for (let row = Math.max(0, Math.floor(top / PITCH)); row < count; row++) {
          if (row * PITCH >= top + height) break;
          expect(drawn.has(row)).toBe(true);
        }
        // And few others, however long the list.
        expect(drawn.size).toBeLessThanOrEqual(height / PITCH + 62);
      },
    ),
  );
});

test("rows and gaps add up to the whole list, in order, each row once", () => {
  fc.assert(
    fc.property(
      fc.nat(2_000),
      fc.nat(2_000),
      fc.nat(200),
      fc.array(fc.integer({ min: -1, max: 2_100 }), { maxLength: 3 }),
      (count, from, length, keep) => {
        let at = 0;
        for (const piece of piecesOf(count, { from, to: from + length }, keep)) {
          if ("row" in piece) {
            expect(piece.row).toBe(at);
            at++;
          } else {
            expect(piece.gap).toBeGreaterThan(0);
            at += piece.gap;
            expect(piece.before).toBe(at);
          }
        }
        expect(at).toBe(count);
        const rows = piecesOf(count, { from, to: from + length }, keep).flatMap((p) =>
          "row" in p ? [p.row] : [],
        );
        for (const row of keep) expect(rows.includes(row)).toBe(row >= 0 && row < count);
      },
    ),
  );
});
