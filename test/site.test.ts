// Site map helpers that don't need the game files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fenceLines } from '../src/export/site.ts';

/** map cells from rows of '.' (open) and 'c' (fence), origin at (0, 0) */
function cells(rows: string[]): Map<string, number> {
  const m = new Map<string, number>();
  rows.forEach((row, y) => [...row].forEach((ch, x) => m.set(`${x},${y}`, ch === 'c' ? 0xc : 9)));
  return m;
}

test('a two-tile fence band becomes one line along its middle, ends extended to the band ends', () => {
  const f = fenceLines(cells(['......', '.cccc.', '.cccc.', '......']), 10, 20);
  assert.deepEqual(f, [[11, 22, 15, 22]]);
});

test('a fence turning a corner gives two lines meeting at the corner', () => {
  const f = fenceLines(cells(['.....', '.ccc.', '.ccc.', '..cc.', '..cc.', '.....']), 0, 0);
  assert.deepEqual(
    f.map((s) => s.join(',')).sort(),
    ['1,2,3,2', '3,2,3,5'],
  );
});
