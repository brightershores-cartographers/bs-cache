// Objects placed in a room, from its assetBundle2 entry.
//
// The entry starts with a pool: a count n, then n values. Pool values can be composites (lists and structs) whose
// fields follow them, so the pool is n *trees*, and references (tag 0x00) inside the entry index those trees, not
// flat values. Struct field counts aren't stored; the classes that occur in room pools are listed in FIELDS.
//
// After the pool comes the room body: <width> <height> <layers> <bool> ... and, further on, a list of
// width * height * layers slots, layer-major (all cells of layer 0, then layer 1, ...). Layers are height steps,
// not floors. Each slot holds the objects standing there as class-422 structs:
//     {422  <object id> <variant id | $none> <int flags> <offset | $none> <list> <int>}
// where <offset> is a class-144 struct whose first two fields move the object by whole tiles from the slot.
// The object id is a datatable record: scenery shared by many tiles (grass, walls) or, for things you can
// interact with (trees, trunks, chests), a record of its own used in that one room. An object covering several
// tiles is listed in each of them.
//
// Other lists of the same size hold terrain (a handful of ids repeated everywhere); the placement list is the
// first one with more than a few distinct ids.
//
// Ground: a list of width * height * k datatable record ids (k = 2 so far; only the first layer is used) picks a
// ground material slot per cell. There are five slot records in the whole game. The most common is the base
// (grass outdoors, the walls of interiors), the second the walkable surface (paths, interior floors), the third water, the others
// rarer. Which texture a slot shows depends on the room's environment, which isn't decoded.

import type { GameFiles } from './bundles.ts';
import { Reader } from './reader.ts';
import type { Room } from './rooms.ts';
import { readValues, TAG, type Value } from './values.ts';

/** field count per struct class, for classes found in room pools */
const FIELDS: Record<number, number> = { 144: 4, 329: 7, 422: 6, 456: 2, 477: 4, 644: 4 };

export interface Placement {
  /** datatable record of the object */
  id: number;
  /** grid cell (0,0 is one tile up-left of the interior) */
  x: number;
  y: number;
  /** height step */
  layer: number;
  /** the struct's int field; its low two bits are the object's rotation in quarter turns */
  flags: number;
}

interface RoomTree {
  flat: Value[];
  /** flat index of each pool tree */
  entries: number[];
  bodyStart: number;
}

function end(flat: Value[], j: number): number {
  const v = flat[j];
  if (!v) throw new Error('room data ends inside a value');
  let n: number;
  if (v.tag === TAG.list) n = v.v[0]!;
  else if (v.tag === TAG.struct) {
    const f = FIELDS[v.v[0]!];
    if (f === undefined) throw new Error(`unknown struct class ${v.v[0]} in room pool`);
    n = f;
  } else return j + 1;
  let k = j + 1;
  for (let c = 0; c < n; c++) k = end(flat, k);
  return k;
}

function roomTree(files: GameFiles, room: Room): RoomTree {
  const r = new Reader(files.bundle(2).data(room.data));
  const n = r.varint();
  const { values: flat } = readValues(r, 10_000_000);
  const entries: number[] = [];
  let i = 0;
  for (let e = 0; e < n; e++) {
    entries.push(i);
    i = end(flat, i);
  }
  return { flat, entries, bodyStart: i };
}

/** Ground slot record id per grid cell (row-major), or null if the room has no ground list. */
export function roomGround(files: GameFiles, room: Room): number[] | null {
  const { flat, entries, bodyStart } = roomTree(files, room);
  const res = (v: Value | undefined) => (v?.tag === TAG.ref ? flat[entries[v.v[0]!]!] : v);
  const WH = room.width * room.height;
  for (let s = bodyStart; s < flat.length; s++) {
    const v = flat[s]!;
    if (v.tag !== TAG.list || v.v[0] === 0 || v.v[0]! % WH) continue;
    const ids: number[] = [];
    for (let i = 0; i < WH; i++) {
      const t = res(flat[s + 1 + i]);
      if (t?.tag !== TAG.dtRef) break;
      ids.push(t.v[0]!);
    }
    if (ids.length === WH) return ids;
  }
  return null;
}

export function roomPlacements(files: GameFiles, room: Room): Placement[] {
  const t = roomTree(files, room);
  const { flat, entries, bodyStart } = t;
  const res = (v: Value | undefined) => (v?.tag === TAG.ref ? flat[entries[v.v[0]!]!] : v);
  const layers = res(flat[bodyStart + 2]);
  if (layers?.tag !== TAG.int) return [];
  const W = room.width, H = room.height, N = W * H * layers.v[0]!;
  // object ids of the 422 structs in the value at j (following references); returns the index after it
  const collect = (j: number, acc: [number, number, number, number][], depth = 0): number => {
    const v = flat[j]!;
    if (v.tag === TAG.ref) {
      const e = entries[v.v[0]!];
      if (e !== undefined && depth < 8) collect(e, acc, depth + 1);
      return j + 1;
    }
    if (v.tag === TAG.struct && v.v[0] === 422) {
      const id = res(flat[j + 1]);
      // fourth field: a class-144 tile offset, or $none
      let k = j + 1;
      for (let f = 0; f < 2; f++) k = end(flat, k);
      const fl = res(flat[k]);
      const flags = fl?.tag === TAG.int ? fl.v[0]! : 0;
      k = end(flat, k);
      const off = res(flat[k]);
      let dx = 0, dy = 0;
      if (off?.tag === TAG.struct && off.v[0] === 144) {
        const fx = flat[k] === off ? k : entries[flat[k]!.v[0]!]!;
        const a = res(flat[fx + 1]), b = res(flat[fx + 2]);
        if (a?.tag === TAG.int && b?.tag === TAG.int) [dx, dy] = [a.v[0]!, b.v[0]!];
      }
      if (id?.tag === TAG.dtRef) acc.push([id.v[0]!, dx, dy, flags]);
    }
    if (v.tag === TAG.list || v.tag === TAG.struct) {
      const e = end(flat, j);
      for (let k = j + 1; k < e; ) k = collect(k, acc, depth + 1);
      return e;
    }
    return j + 1;
  };
  for (let s = bodyStart; s < flat.length; s++) {
    const v = flat[s]!;
    if (v.tag !== TAG.list || v.v[0] !== N) continue;
    const out: Placement[] = [];
    let k = s + 1;
    for (let i = 0; i < N; i++) {
      const acc: [number, number, number, number][] = [];
      k = collect(k, acc);
      const c = i % (W * H);
      for (const [id, dx, dy, flags] of acc) out.push({ id, x: (c % W) + dx, y: Math.floor(c / W) + dy, layer: Math.floor(i / (W * H)), flags });
    }
    if (new Set(out.map((p) => p.id)).size > 3) return out;
  }
  return [];
}
