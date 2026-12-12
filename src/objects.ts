// Object markers: interactive things placed in rooms (trees, trunks, chests, banks, ground items, ...).
//
// Positions come from the rooms' placement lists (placements.ts). An interactive object is a datatable record of
// its own, used in one room only; its name is in that record. Those records use typed fields that aren't
// decoded, but they share a recognisable header
//     0c <name> 0d <symbol>      (false, name, true, $outlined / $invisible / $outlined_and_clickable)
// where <name> is a pool string, a reference to a pool node (a class-460 struct whose first field is the name
// string, used by trees and workstations) or a record id (resolved through category names, records.ts).
//
// Which header belongs to which record. Records are stored in id order: room records, whose ids are solved in
// markers.ts, are strictly increasing in the file, so they give (offset, id) anchors to interpolate between.
// Records created together form a group in the record index and sit next to each other in the file. A group
// of n records is matched to n consecutive headers with the same name close to the group's interpolated
// offset, preferring runs that start and end where the name changes; each header is used once, closest match
// first. Groups whose records have no header (scenery, effects) simply find no match. Inside a matched run the
// k-th header is given to the k-th record by rank; within a run all names are the same, so the order only
// matters for that.

import type { GameFiles } from './bundles.ts';
import type { Datatable } from './datatable.ts';
import { poolObjects, solveRoomIds, type Marker, type PoolObjects } from './markers.ts';
import { roomPlacements, type Placement } from './placements.ts';
import { categoryNames, recordIndex, type RecordIndex } from './records.ts';
import { Reader } from './reader.ts';
import { findRooms, type Room } from './rooms.ts';
import { TAG } from './values.ts';

interface Header {
  at: number;
  /** pool index of the name */
  ref: number;
}

/** how far (bytes) a group may sit from its interpolated offset */
const WINDOW = 12_000;
/** window for the second pass, with denser anchors */
const SINGLE_WINDOW = 4_000;
/** headers of one group are never further apart than this */
const MAX_GAP = 3_000;

function headers(dt: Datatable, from: number): Header[] {
  const b = dt.buf;
  const out: Header[] = [];
  for (let p = b.indexOf(0x0c, from); p >= 0 && p < b.length - 4; p = b.indexOf(0x0c, p + 1)) {
    if (b[p + 1] !== TAG.ref) continue;
    const r = new Reader(b, p + 2);
    let ref: number, sym: number;
    try {
      ref = r.varint();
      if (b[r.pos] !== TAG.true || b[r.pos + 1] !== TAG.symbol) continue;
      r.pos += 2;
      sym = r.varint();
    } catch {
      continue;
    }
    if (sym < dt.symbols.length) out.push({ at: p + 1, ref });
  }
  return out;
}

/** Display name for a header's name reference. */
function headerName(dt: Datatable, objects: PoolObjects, categories: Map<number, string>, ref: number): string | null {
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim() || null;
  const v = dt.pool.get(ref);
  if (v) {
    if (v.tag === TAG.string) return clean(dt.text(v.v));
    if (v.tag === TAG.dtRef) return categories.get(v.v[0]!) ?? null;
    return null;
  }
  const j = objects.nodes.get(ref);
  if (j === undefined || objects.values[j]!.tag !== TAG.struct) return null;
  const f = objects.values[j + 1];
  const t = f?.tag === TAG.ref && !f.raw ? dt.pool.get(f.v[0]!) : f;
  return t?.tag === TAG.string ? clean(dt.text(t.v)) : null;
}

/** Linear interpolation of record offsets from (id, offset) anchors sorted by id. */
function offsetOf(anchors: [number, number][], id: number): number {
  let lo = 0, hi = anchors.length - 1;
  if (id <= anchors[0]![0]) return anchors[0]![1];
  if (id >= anchors[hi]![0]) return anchors[hi]![1];
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (anchors[m]![0] <= id) lo = m;
    else hi = m;
  }
  const [i0, o0] = anchors[lo]!, [i1, o1] = anchors[hi]!;
  return o0 + ((o1 - o0) * (id - i0)) / (i1 - i0);
}

/**
 * Order-preserving assignment of groups (in file order) to runs of same-name headers near their interpolated
 * offsets: the heaviest set of matches whose header runs don't overlap and keep the groups' order. Solved over
 * header positions with a Fenwick tree of prefix maxima.
 */
function align(
  groups: { id: number }[][],
  heads: Header[],
  anchors: [number, number][],
  window: number,
  minSize: number,
): { group: number; start: number }[] {
  const lowerBound = (p: number) => {
    let l = 0, h = heads.length;
    while (l < h) {
      const m = (l + h) >> 1;
      if (heads[m]!.at < p) l = m + 1;
      else h = m;
    }
    return l;
  };
  type Choice = { group: number; start: number; n: number; weight: number };
  const choices: Choice[][] = [];
  groups.forEach((g, gi) => {
    const n = g.length;
    if (n < minSize) return;
    const est = offsetOf(anchors, Math.min(...g.map((m) => m.id)));
    const list: Choice[] = [];
    for (let s = lowerBound(est - window), e = lowerBound(est + window); s < e && s + n <= heads.length; s++) {
      const ref = heads[s]!.ref;
      let ok = true;
      for (let k = 1; k < n && ok; k++) ok = heads[s + k]!.ref === ref && heads[s + k]!.at - heads[s + k - 1]!.at <= MAX_GAP;
      if (!ok) continue;
      const startsRun = s === 0 || heads[s - 1]!.ref !== ref;
      const endsRun = s + n >= heads.length || heads[s + n]!.ref !== ref;
      const score = Math.abs(heads[s]!.at - est) + (startsRun ? 0 : window / 2) + (endsRun ? 0 : window / 2);
      if (score <= window) list.push({ group: gi, start: s, n, weight: n * (2 - score / window) });
    }
    if (list.length) choices.push(list);
  });
  const size = heads.length + 1;
  const treeVal = new Float64Array(size + 1);
  const treeArg = new Int32Array(size + 1).fill(-1);
  const picked: { c: Choice; prev: number }[] = [];
  const query = (i: number): [number, number] => {
    let v = 0, arg = -1;
    for (i++; i > 0; i -= i & -i) if (treeVal[i]! > v) [v, arg] = [treeVal[i]!, treeArg[i]!];
    return [v, arg];
  };
  const update = (i: number, v: number, arg: number) => {
    for (i++; i <= size; i += i & -i) if (v > treeVal[i]!) [treeVal[i], treeArg[i]] = [v, arg];
  };
  let bestV = 0, bestArg = -1;
  for (const list of choices) {
    // a group's own choices must not chain onto each other: query all before updating
    const pending = list.map((c) => {
      const [v, prev] = query(c.start);
      return { c, v: v + c.weight, prev };
    });
    for (const p of pending) {
      picked.push({ c: p.c, prev: p.prev });
      update(p.c.start + p.c.n, p.v, picked.length - 1);
      if (p.v > bestV) [bestV, bestArg] = [p.v, picked.length - 1];
    }
  }
  const out: { group: number; start: number }[] = [];
  for (let k = bestArg; k >= 0; k = picked[k]!.prev) out.push({ group: picked[k]!.c.group, start: picked[k]!.c.start });
  return out.reverse();
}

/** Record id -> name for records that carry an object header. */
export function objectNames(
  dt: Datatable,
  files: GameFiles,
  rooms: Room[] = findRooms(dt),
  objects: PoolObjects = poolObjects(dt),
  index: RecordIndex = recordIndex(dt),
): Map<number, string> {
  const roomIds = solveRoomIds(dt, files, rooms, objects);
  const anchors = [...roomIds].map(([id, r]) => [id, r.record] as [number, number]).sort((a, b) => a[0] - b[0]);
  // keep anchors whose offsets increase with the id
  const mono: [number, number][] = [];
  for (const a of anchors) if (!mono.length || a[1] > mono[mono.length - 1]![1]) mono.push(a);
  const heads = headers(dt, objects.end);
  const groups = new Map<number, { id: number; rank: number }[]>();
  for (const e of index.entries) {
    const info = index.info(e.id);
    if (!info) continue;
    (groups.get(info.group) ?? groups.set(info.group, []).get(info.group)!).push({ id: e.id, rank: info.rank });
  }

  // groups in id order, which is file order
  const sorted = [...groups.values()]
    .map((g) => g.sort((x, y) => x.rank - y.rank))
    .sort((x, y) => Math.min(...x.map((m) => m.id)) - Math.min(...y.map((m) => m.id)));
  // First pass: groups of several records, which rarely match by chance. Their positions are extra anchors for
  // the second pass, which also takes single records with a tighter window.
  const first = align(sorted, heads, mono, WINDOW, 3);
  const extra: [number, number][] = first.map(({ group, start }) => [Math.min(...sorted[group]!.map((m) => m.id)), heads[start]!.at]);
  const dense: [number, number][] = [];
  for (const x of [...mono, ...extra].sort((p, q) => p[0] - q[0])) if (!dense.length || x[1] > dense[dense.length - 1]![1]) dense.push(x);
  const matches = align(sorted, heads, dense, SINGLE_WINDOW, 1);

  const categories = categoryNames(dt);
  const names = new Map<number, string>();
  for (const { group, start } of matches) {
    sorted[group]!.forEach((m, i) => {
      const name = headerName(dt, objects, categories, heads[start + i]!.ref);
      if (name) names.set(m.id, name);
    });
  }
  return names;
}

/** names of object states rather than objects (the felled stump of a tree, a switched-off fixture) */
const STATE_NAMES = new Set(['Inactive', 'Felled']);

/**
 * Object markers in world tiles: one per named object, at the centre of the tiles it covers. A tree or a large
 * fixture is made of several records (the object, its other states, its footprint) that each cover the same
 * tiles, so markers with the same name on the same tile in a room are merged. Records named only after a state
 * (Inactive, Felled) are left out.
 */
export function objectMarkers(dt: Datatable, files: GameFiles, rooms: Room[] = findRooms(dt)): Marker[] {
  const names = objectNames(dt, files, rooms);
  const out: Marker[] = [];
  for (const room of rooms) {
    let list: Placement[];
    try {
      list = roomPlacements(files, room);
    } catch {
      continue;
    }
    const box = new Map<number, [number, number, number, number]>();
    for (const p of list) {
      if (!names.has(p.id)) continue;
      const b = box.get(p.id);
      if (!b) box.set(p.id, [p.x, p.y, p.x, p.y]);
      else box.set(p.id, [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x), Math.max(b[3], p.y)]);
    }
    const seen = new Set<string>();
    for (const [id, [x0, y0, x1, y1]] of box) {
      const name = names.get(id)!;
      if (STATE_NAMES.has(name)) continue;
      const x = room.x - 1 + Math.floor((x0 + x1) / 2), y = room.y - 1 + Math.floor((y0 + y1) / 2);
      const key = `${name}|${x}|${y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, kind: 'object', room, x, y, level: 0, facing: -1 });
    }
  }
  return out;
}
