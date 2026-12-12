// Site map helpers that don't need the game files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fenceLines, railCandidates, railIds } from '../src/export/site.ts';
import type { Placement } from '../src/placements.ts';

/** map cells from rows of '.' (open) and 'c' (fence tiles), origin at (0, 0) */
function cells(rows: string[]): Map<string, number> {
  const m = new Map<string, number>();
  rows.forEach((row, y) => [...row].forEach((ch, x) => m.set(`${x},${y}`, ch === 'c' ? 0xc : 9)));
  return m;
}
const place = (id: number, x: number, y: number, rot: number, mirrored = false): Placement => ({ id, x, y, layer: 0, flags: 128 | rot | (mirrored ? 4 : 0) });

test('a yard fence: rails on one row of the band, facing the band middle', () => {
  const map = cells(['......', '.cccc.', '.cccc.', '......']);
  const ps = [1, 2, 3, 4].map((x) => place(7, x, 2, 3)); // row 2, facing north
  const c = railCandidates(ps, map);
  assert.deepEqual(fenceLines(c.edges, railIds([c]), 10, 20), [[11, 22, 15, 22]]);
});

test('a pier: mirrored planks face both outer edges; a plank surface is not a rail', () => {
  const map = cells(['.cc.', '.cc.', '.cc.', '.cc.']);
  const ps: Placement[] = [];
  for (let y = 0; y < 4; y++) {
    ps.push(place(5, 1, y, 2), place(5, 2, y, 2, true)); // edge planks: west, and mirrored = east
    ps.push(place(6, 1, y, 2), place(6, 2, y, 2)); // deck boards all turned the same way
  }
  const c = railCandidates(ps, map);
  const rails = railIds([c]);
  assert.deepEqual([...rails], [5]);
  assert.deepEqual(fenceLines(c.edges, rails, 0, 0).map((s) => s.join(',')).sort(), ['1,0,1,4', '3,0,3,4']);
});
