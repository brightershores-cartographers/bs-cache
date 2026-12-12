// Rooms.
//
// A room record in the datatable starts with its display name (a string value, "\n" = line break) followed by
// three `true` values and a reference shared by every room record. Further in the record:
//
//   0x13 <n>      the room's assetBundle2 entry (its tile grid and contents)
//   0x2e <x> <y>  map position of the room's interior top-left tile, in world tiles
//   0x00 <w>      pool reference to the grid width (interior + 1 tile border on each side)
//   0x00 <h>      pool reference to the grid height
//
// The assetBundle2 entry is a pool of values followed by the room's data. The first list of exactly w*h values
// is the tile grid (row-major): each cell resolves to an int whose low byte is a tile code (0xf0 = nothing,
// 0xf1 = floor, 0xf2.. = floor and wall variants). The meaning of the other lists is not decoded yet.

import { Reader } from './reader.ts';
import type { GameFiles } from './bundles.ts';
import type { Datatable } from './datatable.ts';
import { readPool, readValue, readValues, TAG, type Value } from './values.ts';

export interface Room {
  name: string;
  /** byte offset of the record in the datatable */
  record: number;
  /** assetBundle2 entry with the room's data */
  data: number;
  /** interior top-left tile */
  x: number;
  y: number;
  /** grid size, border included */
  width: number;
  height: number;
}

export interface RoomGrid {
  width: number;
  height: number;
  /** row-major tile codes; null where a cell does not resolve to an int */
  cells: (number | null)[];
}

const SCAN_TOKENS = 2000;

export function findRooms(dt: Datatable): Room[] {
  const b = dt.buf;
  const pool = dt.pool;
  // Candidate records: <string> 0d 0d 0d 00 <ref>. The ref is the same for all rooms; keep the most common one.
  const candidates: { at: number; name: string; ref: number; after: number }[] = [];
  const marker = Buffer.from([0x0d, 0x0d, 0x0d, 0x00]);
  for (let i = b.indexOf(marker, pool.end); i >= 0; i = b.indexOf(marker, i + 1)) {
    const str = findStringEndingAt(b, i);
    if (!str) continue;
    const r = new Reader(b, i + 4);
    const ref = r.varint();
    candidates.push({ at: str.at, name: dt.text(str.chars), ref, after: r.pos });
  }
  const counts = new Map<number, number>();
  for (const c of candidates) counts.set(c.ref, (counts.get(c.ref) ?? 0) + 1);
  const roomRef = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];

  const rooms: Room[] = [];
  for (const c of candidates) {
    if (c.ref !== roomRef) continue;
    const { values } = readValues(new Reader(b, c.after), SCAN_TOKENS);
    // <b2 entry> <position> <width> <height>; the position is inline (0x2e) or a pool reference to one
    const k = values.findIndex((v, i) => values[i - 1]?.tag === TAG.b2 && (v.tag === TAG.intPair || pool.get(v.v[0]!)?.tag === TAG.intPair && v.tag === TAG.ref));
    if (k < 0) continue;
    const pos = values[k]!.tag === TAG.intPair ? values[k]! : pool.get(values[k]!.v[0]!)!;
    const w = values[k + 1], h = values[k + 2];
    const width = w?.tag === TAG.ref ? pool.int(w.v[0]!) : undefined;
    const height = h?.tag === TAG.ref ? pool.int(h.v[0]!) : undefined;
    if (width === undefined || height === undefined) continue;
    rooms.push({
      name: c.name.replace(/\r?\n/g, ' ').trim(),
      record: c.at,
      data: values[k - 1]!.v[0]!,
      x: pos.v[0]!,
      y: pos.v[1]!,
      width,
      height,
    });
  }
  return rooms;
}

/** A string value (0x0e, count, chars) that ends exactly at `end`, if any. */
function findStringEndingAt(b: Buffer, end: number): { at: number; chars: number[] } | null {
  for (let len = 2; len <= 200 && end - len >= 0; len++) {
    const at = end - len;
    if (b[at] !== TAG.string) continue;
    const r = new Reader(b, at);
    let v: Value;
    try {
      v = readValue(r);
    } catch {
      continue;
    }
    if (r.pos === end && v.v.length > 0) return { at, chars: v.v };
  }
  return null;
}

function roomData(files: GameFiles, room: Room): { pool: Value[]; values: Value[] } {
  const r = new Reader(files.bundle(2).data(room.data));
  const pool = readPool(r);
  const { values } = readValues(r, 10_000_000);
  return { pool, values };
}

/**
 * The datatable reference stored just before the room's position in its assetBundle2 entry. It is shared by
 * rooms of the same kind of place (overworld, a mine, indoor variants), which separates areas whose world
 * coordinates overlap. Meaning inferred; null when the entry does not have it.
 */
export function roomEnvironment(files: GameFiles, room: Room): number | null {
  const { values } = roomData(files, room);
  const k = values.findIndex((v) => v.tag === TAG.intPair && v.v[0] === room.x && v.v[1] === room.y);
  if (k < 0) return null;
  for (let i = k - 1; i >= Math.max(0, k - 3); i--) if (values[i]!.tag === TAG.dtRef) return values[i]!.v[0]!;
  return null;
}

export function roomGrid(files: GameFiles, room: Room): RoomGrid | null {
  const { pool, values } = roomData(files, room);
  const n = room.width * room.height;
  const k = values.findIndex((v) => v.tag === TAG.list && v.v[0] === n);
  if (k < 0) return null;
  const cells = values.slice(k + 1, k + 1 + n).map((v) => {
    const target = v.tag === TAG.ref ? pool[v.v[0]!] : v;
    return target && target.tag === TAG.int ? target.v[0]! : null;
  });
  return { width: room.width, height: room.height, cells };
}

/**
 * The room's in-game map drawing, from its datatable record: after the grid size comes a 0x9105 value, a struct,
 * then two lists of the same length: block positions (int pairs, grid coordinates, 2x2 tiles each, the grid
 * plus a one-tile ring) and one int per block holding a code per tile, little-endian bytes in the order
 * top-left, top-right, bottom-left, bottom-right. 9 = open map area (floor, or the shadow outside the walls),
 * other codes are walls and fixtures (1, 8 = wall; b = solid furniture like a fountain).
 */
export function roomMapCells(dt: Datatable, room: Room): Map<string, number> | null {
  const { values } = readValues(new Reader(dt.buf, room.record), SCAN_TOKENS + 400);
  const k = values.findIndex((v) => v.tag === 0x9105);
  const list = values[k + 2];
  if (k < 0 || list?.tag !== TAG.list) return null;
  const n = list.v[0]!;
  const res = (v: Value | undefined) => (v?.tag === TAG.ref ? dt.pool.get(v.v[0]!) : v);
  const out = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const p = res(values[k + 3 + i]), c = res(values[k + 4 + n + i]);
    if (p?.tag !== TAG.intPair || c?.tag !== TAG.int) return null;
    const v = c.v[0]! >>> 0;
    const [x, y] = p.v as [number, number];
    out.set(`${x},${y}`, v & 255);
    out.set(`${x + 1},${y}`, (v >>> 8) & 255);
    out.set(`${x},${y + 1}`, (v >>> 16) & 255);
    out.set(`${x + 1},${y + 1}`, v >>> 24);
  }
  return out;
}
