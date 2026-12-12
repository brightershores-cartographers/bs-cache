// NPC spawn markers (names and tile positions) from the datatable.
//
// Objects in the datatable. Past the simple constants (ints, floats, strings, ... read by Pool), the pool goes on
// with composite objects: a struct (tag 0x24), a list (0x20) or a reference array (0x2c), each followed by its
// fields or elements as ordinary values. Every composite value is one node, numbered in file order, and a
// container's elements are written before it (post-order), so a list `20:1 @N` whose element is a node usually
// points at the container just before it. The numbering is calibrated on those lists rather than counted from
// the start, because a few stretches (bit-packed tables right after the constants) can't be parsed.
//
// NPC spawns. Each NPC placement is written as
//     26:<room id>  <position>  0c  $chunk  $any <facing> ... 0c <name> ...
// where <position> is a class-669 struct (x, y, level, facing), inline or as a reference to a pool node, in
// the tile grid of the room (grid cell 0,0 is one tile up-left of the room's interior, as in rooms.ts). The name
// is a string for named NPCs; generic ones (foes, fishing spots) reference a record whose name comes from the
// category lists (records.ts → categoryNames). The rest (training dummies, a few others) stay unnamed. An NPC
// has one placement per quest state, so the same name can show up in several places.
//
// Room ids. Room records don't hold their own id. Each lists, after the $all symbol, the ids of the rooms its
// exits lead to, and its assetBundle2 entry gives every exit's tile and the tile it arrives at in the other room.
// That pins the other room's position, which identifies it among the rooms found by findRooms.

import type { GameFiles } from './bundles.ts';
import type { Datatable } from './datatable.ts';
import { Reader } from './reader.ts';
import { categoryNames } from './records.ts';
import { findRooms, type Room } from './rooms.ts';
import { readPool, readValue, readValues, TAG, type Value } from './values.ts';

/** A value, or (raw) a varint that didn't parse as a value: the stream is read on past unknown tags. */
export interface LooseValue extends Value {
  raw?: boolean;
}

const MAX_LOOSE_STRING = 4000;

/** Read values from start to end, turning bytes that don't parse into raw varints. */
export function readLoose(buf: Buffer, start: number, end: number): LooseValue[] {
  const out: LooseValue[] = [];
  let p = start;
  while (p < end) {
    const r = new Reader(buf, p);
    try {
      const v = readValue(r);
      // a misread string length would swallow megabytes; real strings are short
      if (v.tag !== TAG.string || v.v.length <= MAX_LOOSE_STRING) {
        out.push(v);
        p = r.pos;
        continue;
      }
    } catch {}
    const r2 = new Reader(buf, p);
    let x = 0;
    try {
      x = r2.varint();
    } catch {
      r2.pos = p + 1;
    }
    out.push({ tag: -2, v: [x], at: p, raw: true });
    p = r2.pos;
  }
  return out;
}

const CONTAINERS = new Set([TAG.struct, TAG.list, 0x2c]);
/** a calibration stays valid this many containers past the last list that confirmed it */
const CALIBRATION_REACH = 2000;

export interface PoolObjects {
  /** values from the first parsable byte after the constant pool to the end of the calibrated stretch */
  values: LooseValue[];
  /** node id -> index in values */
  nodes: Map<number, number>;
  end: number;
}

const objectsCache = new WeakMap<Datatable, PoolObjects>();
const tailCache = new WeakMap<Datatable, LooseValue[]>();

/** Loose values from the end of the calibrated objects to the end of the datatable (records), cached. */
export function recordValues(dt: Datatable): LooseValue[] {
  let v = tailCache.get(dt);
  if (!v) tailCache.set(dt, (v = readLoose(dt.buf, poolObjects(dt).end, dt.buf.length)));
  return v;
}

export function poolObjects(dt: Datatable): PoolObjects {
  let o = objectsCache.get(dt);
  if (!o) objectsCache.set(dt, (o = readPoolObjects(dt)));
  return o;
}

function readPoolObjects(dt: Datatable): PoolObjects {
  const b = dt.buf;
  const start = resync(b, dt.pool.end);
  const scanEnd = Math.min(b.length, start + 4_000_000);
  const values = readLoose(b, start, scanEnd);
  const cont: number[] = [];
  values.forEach((v, i) => {
    if (CONTAINERS.has(v.tag)) cont.push(i);
  });
  const firstObject = dt.pool.values.length;
  const offsetAt = new Array<number>(cont.length).fill(NaN);
  for (let k = 1; k < cont.length; k++) {
    const v = values[cont[k]!]!;
    const e = values[cont[k]! + 1];
    if (v.tag === TAG.list && v.v[0] === 1 && e?.tag === TAG.ref && e.v[0]! >= firstObject) offsetAt[k - 1] = e.v[0]! - (k - 1);
  }
  const nodes = new Map<number, number>();
  let cur = NaN, since = 0, lastCalibrated = 0;
  for (let k = 0; k < cont.length; k++) {
    if (!Number.isNaN(offsetAt[k]!)) {
      cur = offsetAt[k]!;
      since = 0;
      lastCalibrated = k;
    } else if (++since > CALIBRATION_REACH) cur = NaN;
    if (Number.isNaN(cur)) continue;
    const n = k + cur;
    if (!nodes.has(n)) nodes.set(n, cont[k]!);
  }
  const end = values[cont[lastCalibrated]!]?.at ?? start;
  return { values, nodes, end };
}

/** First offset from `from` where 300 values in a row parse. */
function resync(b: Buffer, from: number): number {
  for (let s = from; s < b.length; s++) {
    const r = new Reader(b, s);
    let n = 0;
    try {
      while (n < 300) {
        readValue(r);
        n++;
      }
    } catch {
      continue;
    }
    return s;
  }
  return from;
}

export interface NpcSpawn {
  /** null when the name isn't resolved */
  name: string | null;
  roomId: number;
  /** tile in the room's grid (cell 0,0 is one tile up-left of the interior) */
  x: number;
  y: number;
  level: number;
  /** datatable id of the facing direction (one of four) */
  facing: number;
  /** byte offset of the entry, for debugging */
  at: number;
}

export function npcSpawns(dt: Datatable, objects = poolObjects(dt), categories: Map<number, string> = new Map()): NpcSpawn[] {
  const pool = dt.pool;
  const res = (v: LooseValue | undefined) => (v && v.tag === TAG.ref && !v.raw ? pool.get(v.v[0]!) : v);
  const chunk = dt.symbols.indexOf('$chunk');
  const ov = objects.values;
  const pos669 = (vals: LooseValue[], i: number) => {
    const x = res(vals[i + 1]), y = res(vals[i + 2]), z = res(vals[i + 3]), f = res(vals[i + 4]);
    if (![x, y, z].every((t) => t?.tag === TAG.int)) return null;
    return { x: x!.v[0]!, y: y!.v[0]!, level: z!.v[0]!, facing: f?.tag === TAG.dtRef ? f.v[0]! : -1 };
  };
  const position = (vals: LooseValue[], i: number) => {
    const v = vals[i]!;
    if (v.tag === TAG.struct && v.v[0] === 669) return pos669(vals, i);
    if (v.tag === TAG.ref && !v.raw) {
      const j = objects.nodes.get(v.v[0]!);
      if (j !== undefined && ov[j]!.tag === TAG.struct && ov[j]!.v[0] === 669) return pos669(ov, j);
    }
    return null;
  };
  const vals = objects === poolObjects(dt) ? recordValues(dt) : readLoose(dt.buf, objects.end, dt.buf.length);
  const out: NpcSpawn[] = [];
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i]!;
    if (v.tag !== TAG.symbol || v.v[0] !== chunk) continue;
    for (let j = i - 1; j >= Math.max(1, i - 8); j--) {
      const p = position(vals, j);
      if (!p) continue;
      const room = res(vals[j - 1]);
      if (room?.tag !== TAG.dtRef) break;
      // the name follows the first false (0c) after $chunk
      let name: string | null = null;
      const f = vals.slice(i + 1, i + 12).findIndex((x) => x.tag === TAG.false);
      const t = f >= 0 ? res(vals[i + 2 + f]) : undefined;
      if (t?.tag === TAG.string) name = dt.text(t.v).replace(/\s+/g, ' ').trim() || null;
      else if (t?.tag === TAG.dtRef) name = categories.get(t.v[0]!) ?? null;
      out.push({ name, roomId: room.v[0]!, ...p, at: v.at });
      break;
    }
  }
  return out;
}

/** A way out of a room: the exit tile in this room's grid leads to room `id`, arriving at `dest` in its grid. */
export interface RoomLink {
  id: number;
  exit: [number, number];
  dest: [number, number];
}

/**
 * Exits of a room. The room record lists, after $all, the ids of the rooms it leads to and a parallel list of
 * link numbers (both inline or as pool nodes). The room's assetBundle2 entry has one class-510 struct per exit:
 * exit tile (int triple), ..., link number, destination tile (int pair).
 */
export function roomLinks(dt: Datatable, files: GameFiles, room: Room, objects: PoolObjects): RoomLink[] {
  const { values } = readValues(new Reader(dt.buf, room.record), 400);
  const k = values.findIndex((v) => v.tag === TAG.symbol && dt.symbols[v.v[0]!] === '$all');
  if (k < 0) return [];
  const res = (v: LooseValue | undefined) => (v?.tag === TAG.ref && !v.raw ? dt.pool.get(v.v[0]!) : v);
  // read a list at values[i] (inline) or the pool node it references; returns elements and the index after it
  const list = (i: number): [LooseValue[], number] => {
    const v = values[i];
    if (v?.tag === TAG.list) return [values.slice(i + 1, i + 1 + v.v[0]!), i + 1 + v.v[0]!];
    if (v?.tag === TAG.ref) {
      const j = objects.nodes.get(v.v[0]!);
      const o = objects.values;
      if (j !== undefined && o[j]!.tag === TAG.list) return [o.slice(j + 1, j + 1 + o[j]!.v[0]!), i + 1];
    }
    return [[], i + 1];
  };
  const [idList, next] = list(k + 1);
  const [numList] = list(next);
  const ids = idList.map((e) => res(e)).map((t) => (t?.tag === TAG.dtRef ? t.v[0]! : -1));
  const nums = numList.map((e) => res(e)).map((t) => (t?.tag === TAG.int ? t.v[0]! : NaN));
  const byNum = new Map<number, number>();
  nums.forEach((n, i) => {
    if (ids[i]! >= 0 && !Number.isNaN(n)) byNum.set(n, ids[i]!);
  });
  if (!byNum.size) return [];

  const r = new Reader(files.bundle(2).data(room.data));
  const pool = readPool(r);
  const { values: bv } = readValues(r, 10_000_000);
  const bres = (v: Value | undefined) => (v?.tag === TAG.ref ? pool[v.v[0]!] : v);
  const out: RoomLink[] = [];
  for (let i = 0; i < bv.length; i++) {
    if (bv[i]!.tag !== TAG.struct || bv[i]!.v[0] !== 510) continue;
    const ex = bres(bv[i + 1]);
    if (ex?.tag !== 0x2f) continue;
    for (let j = i + 2; j < Math.min(bv.length, i + 16); j++) {
      const d = bres(bv[j]);
      if (d?.tag !== TAG.intPair) continue;
      const num = bres(bv[j - 1]);
      const id = num?.tag === TAG.int ? byNum.get(num.v[0]!) : undefined;
      if (id !== undefined) out.push({ id, exit: [ex.v[0]!, ex.v[1]!], dest: [d.v[0]!, d.v[1]!] });
      break;
    }
  }
  return out;
}

/**
 * Map room ids to rooms. Following an exit of a known room lands next to the target room's destination tile, which
 * fixes the target room's grid origin to within a tile; each exit votes for the room found there.
 */
export function solveRoomIds(dt: Datatable, files: GameFiles, rooms: Room[], objects: PoolObjects): Map<number, Room> {
  const votes = new Map<number, Map<Room, number>>();
  for (const a of rooms) {
    let links: RoomLink[];
    try {
      links = roomLinks(dt, files, a, objects);
    } catch {
      continue;
    }
    for (const l of links) {
      // world tile of the exit, and where the destination's grid origin must then be
      const wx = a.x - 1 + l.exit[0], wy = a.y - 1 + l.exit[1];
      const ox = wx - l.dest[0], oy = wy - l.dest[1];
      const cands = rooms.filter((b) => b !== a && Math.abs(b.x - 1 - ox) <= 1 && Math.abs(b.y - 1 - oy) <= 1 && l.dest[0] < b.width && l.dest[1] < b.height);
      if (cands.length !== 1) continue;
      const m = votes.get(l.id) ?? votes.set(l.id, new Map()).get(l.id)!;
      m.set(cands[0]!, (m.get(cands[0]!) ?? 0) + 1);
    }
  }
  const out = new Map<number, Room>();
  for (const [id, m] of votes) {
    const best = [...m].sort((x, y) => y[1] - x[1]);
    if (best.length === 1 || best[0]![1] > best[1]![1]) out.set(id, best[0]![0]);
  }
  return out;
}

export interface Marker {
  name: string | null;
  kind: 'npc' | 'object';
  room: Room;
  /** world tile */
  x: number;
  y: number;
  level: number;
  facing: number;
}

/** NPC markers in world tiles. Placements whose room id can't be resolved are dropped. */
export function npcMarkers(dt: Datatable, files: GameFiles, rooms: Room[] = findRooms(dt)): { markers: Marker[]; unresolved: number } {
  const objects = poolObjects(dt);
  const spawns = npcSpawns(dt, objects, categoryNames(dt));
  const ids = solveRoomIds(dt, files, rooms, objects);
  const markers: Marker[] = [];
  let unresolved = 0;
  for (const s of spawns) {
    const room = ids.get(s.roomId);
    if (!room) {
      unresolved++;
      continue;
    }
    markers.push({ name: s.name, kind: 'npc', room, x: room.x - 1 + s.x, y: room.y - 1 + s.y, level: s.level, facing: s.facing });
  }
  return { markers, unresolved };
}
