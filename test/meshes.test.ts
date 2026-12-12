// Runs against a local install (BS_GAME_DIR or the default Steam folder); skipped when it is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_GAME_DIR, GameFiles } from '../src/bundles.ts';
import { parseMesh } from '../src/meshes.ts';
import { parseRig, invert34, mul34 } from '../src/rigs.ts';
import { parseAnimation } from '../src/anims.ts';
import { rigForMesh, rigForAnimation, allRigs } from '../src/match.ts';
import { toGlb } from '../src/export/gltf.ts';

const dir = process.env.BS_GAME_DIR ?? DEFAULT_GAME_DIR;
const have = fs.existsSync(`${dir}/assetBundle0`);
const skip = !have && 'game files not found';

test('invert34', () => {
  const m = [0, -1, 0, 5, 1, 0, 0, -2, 0, 0, 2, 3];
  const id = mul34(m, invert34(m));
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0].forEach((x, i) => assert.ok(Math.abs(id[i]! - x) < 1e-9));
});

test('meshes: layout found, quad normal decodes', { skip }, () => {
  const b5 = new GameFiles(dir).bundle(5);
  for (const i of [0, 1, 21, 500, 9000]) {
    const m = parseMesh(b5.data(i));
    assert.ok(m.stride === 28 || m.stride === 36);
    assert.equal(Math.max(...m.indices), m.vertexCount - 1);
  }
  const quad = parseMesh(b5.data(500));
  assert.equal(quad.vertexCount, 4);
  assert.deepEqual([...quad.normals.slice(0, 3)].map(Math.round), [0, 1, 0]);
});

test('rigs and animations parse to the end', { skip }, () => {
  const f = new GameFiles(dir);
  for (let i = 0; i < f.bundle(6).count; i += 37) assert.ok(parseRig(f.bundle(6).data(i)).bones.length > 0);
  for (let i = 0; i < f.bundle(1).count; i += 101) {
    const a = parseAnimation(f.bundle(1).data(i));
    for (const t of a.tracks) for (const q of t?.rotation ?? []) assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-6);
    assert.ok(rigForAnimation(f, a), 'every animation has a rig with as many bones as tracks');
  }
});

test('skinned glb', { skip }, () => {
  const f = new GameFiles(dir);
  const mesh = parseMesh(f.bundle(5).data(100));
  const m = rigForMesh(f, mesh)!;
  const glb = toGlb({ mesh, rig: allRigs(f)[m.rig] });
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.readUInt32LE(8), glb.length);
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
  assert.equal(json.skins[0].joints.length, allRigs(f)[m.rig]!.bones.length);
});
