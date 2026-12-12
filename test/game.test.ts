// Runs against a local install (BS_GAME_DIR or the default Steam folder); skipped when it is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_GAME_DIR, GameFiles } from '../src/bundles.ts';
import { Datatable } from '../src/datatable.ts';
import { findRooms, roomGrid } from '../src/rooms.ts';
import { parseImageEntry } from '../src/images.ts';
import { unsplit } from '../src/formats/bcn.ts';

const dir = process.env.BS_GAME_DIR ?? DEFAULT_GAME_DIR;
const have = fs.existsSync(`${dir}/assetBundle0`);

test('unsplit rebuilds BC1 blocks from endpoint and index streams', () => {
  const split = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual([...unsplit('bc1', split)], [1, 2, 3, 4, 11, 12, 13, 14, 5, 6, 7, 8, 15, 16, 17, 18]);
});

test('datatable header and pool', { skip: !have && 'game files not found' }, () => {
  const dt = new Datatable(new GameFiles(dir).datatable());
  assert.ok(dt.glyphs.length > 1000);
  assert.ok(dt.symbols.includes('$none'));
  assert.ok(dt.pool.firstOfTag.get(0x0a)! > 0, 'ints follow the tag-2 run');
});

test('rooms decode with positions and grids', { skip: !have && 'game files not found' }, () => {
  const files = new GameFiles(dir);
  const rooms = findRooms(new Datatable(files.datatable()));
  assert.ok(rooms.length > 400, `${rooms.length} rooms`);
  const office = rooms.find((r) => r.name === "Captain Degreene's Office");
  assert.deepEqual(office && [office.x, office.y], [0, 0], 'the tutorial office is the world origin');
  const tg = rooms.find((r) => r.name === 'Training Ground')!;
  assert.deepEqual([tg.x, tg.y, tg.width, tg.height], [-6, 8, 24, 19]);
  assert.equal(roomGrid(files, tg)?.cells.length, 24 * 19);
});

test('image tables', { skip: !have && 'game files not found' }, () => {
  const b3 = new GameFiles(dir).bundle(3);
  const e = parseImageEntry(2, b3.stored(2));
  assert.ok(e && e.images.length > 0);
});

test('room outline follows walls and the door alcove', { skip: !have && 'game files not found' }, async () => {
  const { roomMapCells } = await import('../src/rooms.ts');
  const { roomMask, traceRings } = await import('../src/outline.ts');
  const files = new GameFiles(dir);
  const dt = new Datatable(files.datatable());
  const b = findRooms(dt).find((r) => r.name === 'Barracks')!;
  const g = roomGrid(files, b)!;
  const ring = traceRings(roomMask(g.width, g.height, g.cells, roomMapCells(dt, b)), g.width, g.height)[0]!;
  const xs = ring.map(([x]) => x), ys = ring.map(([, y]) => y);
  assert.equal(Math.max(...xs) - Math.min(...xs), 12, 'interior width');
  assert.ok(Math.max(...ys) - Math.min(...ys) > 6, 'alcove below the main body');
  assert.ok(ring.length > 4, 'not a plain rectangle');
});

test('NPC markers land on their room tiles', { skip: !have && 'game files not found' }, async () => {
  const { npcMarkers } = await import('../src/markers.ts');
  const files = new GameFiles(dir);
  const { markers } = npcMarkers(new Datatable(files.datatable()), files);
  const at = (x: number, y: number) => markers.filter((m) => m.x === x && m.y === y);
  // Ingrina Pelegrin stands in the Barracks; the training dummies (generic, named through their category) in a
  // column of the Training Ground
  assert.ok(at(15, 4).some((m) => m.name === 'Ingrina Pelegrin' && m.room.name === 'Barracks'));
  for (const y of [13, 14, 15]) assert.ok(at(2, y).some((m) => m.name === 'Training Dummy' && m.room.name === 'Training Ground'), `dummy at 2,${y}`);
  assert.ok(at(3, 21).some((m) => m.name === 'Robyn Nockright'));
});

test('object markers: trunks in the Barracks, pine trees on Cliffside Path', { skip: !have && 'game files not found' }, async () => {
  const { objectMarkers } = await import('../src/objects.ts');
  const files = new GameFiles(dir);
  const markers = objectMarkers(new Datatable(files.datatable()), files);
  const named = (name: string, room: string) => markers.filter((m) => m.name === name && m.room.name === room).map((m) => `${m.x},${m.y}`).sort();
  assert.deepEqual(named('Old Trunk', 'Barracks'), ['10,1', '10,3', '10,5', '14,-1', '16,-1', '16,4', '18,-1', '18,4', '20,-1']);
  assert.deepEqual(named('Pine Tree', 'Cliffside Path'), ['192,95', '188,96', '195,87', '195,102', '200,97', '200,102'].sort());
});
