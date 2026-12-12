// Typed values: the encoding shared by the datatable (assetBundle0) and the metadata entries (assetBundle2).
//
// Every value is a varint tag followed by a payload whose shape depends on the tag. Values are read flat:
// a list (tag 0x20) or a struct (tag 0x24) only announces itself, and the values it holds simply follow.
//
// The payload table below was inferred from the data, not taken from the client. A tag is listed only when
// it made every entry that uses it parse to the exact end; meanings are best guesses.

import { Reader } from './reader.ts';

/** payload spec: v = varint, i = int32 BE, f = float32 BE, b = byte, s = string (varint count + varint chars) */
export const TAGS: Record<number, string> = {
  [-1]: '', // null (encoded as varint 0xffffffff)
  0x00: 'v', // reference to a pool entry (index into the enclosing pool)
  0x02: 'v',
  0x06: 'v',
  0x0a: 'i', // int
  0x0b: 'f', // float
  0x0c: '', // false
  0x0d: '', // true
  0x0e: 's', // string
  0x0f: 'v', // symbol (index into the datatable's $symbol table)
  0x11: 'ffff', // rectangle
  0x13: 'v', // assetBundle2 entry
  0x15: 'ffff', // colour (rgba)
  0x18: 'ff', // vec2
  0x19: 'ffffff', // 2x3 affine transform
  0x1a: 'biii', // range (flag, min, max, step)
  0x1b: 'ii', // 64-bit value
  0x1c: 'v',
  0x1e: 'v',
  0x1f: 'ii', // 64-bit value (bit masks)
  0x20: 'v', // list: count, then that many values
  0x22: 'fff', // vec3
  0x24: 'v', // struct: class id, then its fields
  0x25: 'ffffff', // bounding box (min xyz, max xyz)
  0x26: 'v', // reference into the datatable
  0x28: 'ii', // 64-bit value
  0x29: 'iii', // int triple
  0x2a: 'iiii', // 128-bit value
  0x2c: 'v',
  0x2e: 'ii', // int pair (room position)
  0x2f: 'iii',
  0x30: 'ffffffffffff', // 3x4 matrix
  0x33: 'vv',
  0x37: 'vv',
  0x39: 'iiii', // int rectangle
  0x3c: 'iiii',
  0x41: 'ii',
  0x60: 'i',
  0x3d: 'ffff',
  0x40: 'f',
  0x47: 'v',
  0x48: 'iiii',
  0x67: 'v',
  0x73: 'v',
  0x9105: 'v', // a room's map block header (rooms.ts → roomMapCells)
};

export const TAG = {
  ref: 0x00,
  int: 0x0a,
  float: 0x0b,
  false: 0x0c,
  true: 0x0d,
  string: 0x0e,
  symbol: 0x0f,
  b2: 0x13,
  list: 0x20,
  struct: 0x24,
  dtRef: 0x26,
  intPair: 0x2e,
} as const;

/** A decoded value. Strings are kept as char codes until a glyph table is available. */
export interface Value {
  tag: number;
  /** numbers for scalar/vector payloads, char codes for strings */
  v: number[];
  /** byte offset of the tag */
  at: number;
}

export class UnknownTag extends Error {
  tag: number;
  at: number;
  constructor(tag: number, at: number) {
    super(`unknown value tag 0x${tag.toString(16)} at ${at}`);
    this.tag = tag;
    this.at = at;
  }
}

export function readValue(r: Reader): Value {
  const at = r.pos;
  let tag = r.varint();
  if (tag === 0xffffffff) tag = -1;
  const spec = TAGS[tag];
  if (spec === undefined) {
    r.pos = at;
    throw new UnknownTag(tag, at);
  }
  const v: number[] = [];
  for (const c of spec) {
    switch (c) {
      case 'v':
        v.push(r.svarint());
        break;
      case 'i':
        v.push(r.i32());
        break;
      case 'f':
        v.push(r.f32());
        break;
      case 'b':
        v.push(r.u8());
        break;
      case 's': {
        const n = r.varint();
        if (n > 1_000_000) throw new RangeError(`string of ${n} chars at ${at}`);
        for (let k = 0; k < n; k++) v.push(r.varint());
        break;
      }
    }
  }
  return { tag, v, at };
}

/** Read up to n values; stops early (without throwing) at the end of the buffer or at an unknown tag. */
export function readValues(r: Reader, n: number): { values: Value[]; error?: Error } {
  const values: Value[] = [];
  try {
    for (let i = 0; i < n && !r.eof; i++) values.push(readValue(r));
  } catch (e) {
    return { values, error: e as Error };
  }
  return { values };
}

/** A metadata entry (assetBundle2) or the datatable pool: varint count, then that many values. */
export function readPool(r: Reader): Value[] {
  const n = r.varint();
  const { values, error } = readValues(r, n);
  if (error) throw error;
  return values;
}
