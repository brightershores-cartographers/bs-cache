// Datatable records: the record index and record names.
//
// Record index. Between the named-node table and the constant pool the datatable holds one entry per record id
// (the ids that datatable references, tag 0x26, point at): a varint count, then per record a few varints, the
// record id itself (they run 0, 1, 2, ...), and a short trailer (varint, varint, byte). Records from about id
// 61000 on are laid out as
//     [extra varints] <kind> <group> -1 <rank> <id> <trailer>
// <group> is shared by records created together (all trunks of one batch, all variants of one forage item);
// its low 24 bits identify the group. <rank> numbers records in a stable order inside a group. The meaning of
// <kind> isn't known; records of the same prototype usually share it. Older records use a different layout
// (no -1) and are not interpreted here.
//
// The index is located by its shape (count followed by entries numbered 0, 1, 2, ...). Entries have a variable
// number of varints, so each one is found by searching for the next id rather than parsed field by field.
//
// Category names. Many records (forage items, ores, foes, fish) are listed after their display name as
//     "<name>" [one value] 20:<n> <id> <id> ...
// (a category with its members). The first member gets the category's name, which is how names of generic NPCs
// and gathering spots are resolved.

import type { Datatable } from './datatable.ts';
import { poolObjects, recordValues, type LooseValue } from './markers.ts';
import { Reader } from './reader.ts';
import { TAG } from './values.ts';

export interface IndexEntry {
  id: number;
  /** varints before the id */
  fields: number[];
}

export interface RecordInfo {
  kind: number;
  /** low 24 bits of the group field */
  group: number;
  rank: number;
}

export class RecordIndex {
  readonly entries: IndexEntry[];
  /** byte range of the index in the datatable */
  readonly start: number;
  readonly end: number;

  constructor(entries: IndexEntry[], start: number, end: number) {
    this.entries = entries;
    this.start = start;
    this.end = end;
  }

  /** kind, group and rank of a record laid out with a -1 marker, or null */
  info(id: number): RecordInfo | null {
    const e = this.entries[id];
    if (!e) return null;
    const k = e.fields.indexOf(0xffffffff);
    if (k < 2 || k !== e.fields.length - 2) return null;
    return { kind: e.fields[k - 2]!, group: e.fields[k - 1]! & 0xffffff, rank: e.fields[k + 1]! };
  }
}

function varintBytes(n: number): Buffer {
  const o: number[] = [];
  while (n >= 0x80) {
    o.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  o.push(n);
  return Buffer.from(o);
}

/** Varints from a to exactly z, or null if they don't end there. */
function varintsBetween(b: Buffer, a: number, z: number): number[] | null {
  const r = new Reader(b, a);
  const out: number[] = [];
  try {
    while (r.pos < z) out.push(r.varint());
  } catch {
    return null;
  }
  return r.pos === z ? out : null;
}

/** Find the next entry (record `id`) starting at p; returns its fields and the offset after it. */
function nextEntry(b: Buffer, p: number, id: number, total: number): { fields: number[]; end: number } | null {
  const pat = varintBytes(id);
  const nextPat = id + 1 < total ? varintBytes(id + 1) : null;
  for (let q = b.indexOf(pat, p); q >= 0 && q < p + 80; q = b.indexOf(pat, q + 1)) {
    const fields = varintsBetween(b, p, q);
    if (!fields || fields.length < 4) continue;
    const r = new Reader(b, q + pat.length);
    try {
      r.varint();
      r.varint();
    } catch {
      continue;
    }
    const end = r.pos + 1;
    if (nextPat) {
      const n = b.indexOf(nextPat, end);
      if (n < 0 || n - end > 70) continue;
    }
    return { fields, end };
  }
  return null;
}

const indexCache = new WeakMap<Datatable, RecordIndex>();
const categoryCache = new WeakMap<Datatable, Map<number, string>>();

export function recordIndex(dt: Datatable): RecordIndex {
  let x = indexCache.get(dt);
  if (!x) indexCache.set(dt, (x = locateIndex(dt)));
  return x;
}

function locateIndex(dt: Datatable): RecordIndex {
  const b = dt.buf;
  const limit = Math.min(dt.pool.start, b.length);
  // a short run of entries can chain by accident; keep the largest table that parses completely
  let best: RecordIndex | null = null;
  for (let s = dt.afterHeader; s < limit; s++) {
    const r = new Reader(b, s);
    let total: number;
    try {
      total = r.varint();
    } catch {
      continue;
    }
    if (total < 1000 || total > 10_000_000) continue;
    // the first entries must chain
    let p = r.pos;
    let ok = true;
    for (let id = 0; id < 200 && ok; id++) {
      const e = nextEntry(b, p, id, total);
      if (!e || (id === 0 && e.fields.length > 8)) ok = false;
      else p = e.end;
    }
    if (!ok) continue;
    const entries: IndexEntry[] = [];
    p = r.pos;
    for (let id = 0; id < total; id++) {
      const e = nextEntry(b, p, id, total);
      if (!e) break;
      entries.push({ id, fields: e.fields });
      p = e.end;
    }
    if (entries.length === total && total > (best?.entries.length ?? 0)) best = new RecordIndex(entries, s, p);
  }
  if (!best) throw new Error('datatable record index not found');
  return best;
}

/** Record id -> display name of the category list it heads. */
export function categoryNames(dt: Datatable): Map<number, string> {
  let m = categoryCache.get(dt);
  if (!m) categoryCache.set(dt, (m = readCategoryNames(dt)));
  return m;
}

function readCategoryNames(dt: Datatable): Map<number, string> {
  const objects = poolObjects(dt);
  const vals: LooseValue[] = [...objects.values.filter((v) => v.at < objects.end), ...recordValues(dt)];
  const res = (i: number) => {
    const v = vals[i];
    return v && v.tag === TAG.ref && !v.raw ? dt.pool.get(v.v[0]!) : v;
  };
  const out = new Map<number, string>();
  for (let i = 2; i < vals.length - 1; i++) {
    const v = vals[i]!;
    if (v.tag !== TAG.list || v.raw || v.v[0]! < 1 || v.v[0]! > 200) continue;
    const first = res(i + 1);
    if (first?.tag !== TAG.dtRef || out.has(first.v[0]!)) continue;
    for (let k = 1; k <= 2; k++) {
      const s = res(i - k);
      if (s?.tag !== TAG.string) continue;
      const name = dt.text(s.v).replace(/\s+/g, ' ').trim();
      if (name) out.set(first.v[0]!, name);
      break;
    }
  }
  return out;
}
