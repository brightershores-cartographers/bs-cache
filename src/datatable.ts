// The datatable (assetBundle0). Only its leading sections and the constant pool are understood:
//
//   glyphs       varint count; per glyph: u8-length UTF-8 text, u16 code, u16 code, u8 flags, u8 n, n u8-length texts
//                Strings elsewhere are sequences of varint char codes indexing this table.
//   audio        varint count; one varint per audio entry (assetBundle8 has the same count)
//   symbols      varint count; u32-length strings ("$none", "$yes", ...), referenced by symbol values (tag 0x0f)
//   named nodes  varint count; per node: varint gap to the previous node index, u64 BE hash (top 2 bits clear)
//   ...          sections not decoded yet
//   pool         typed values (values.ts), sorted by tag: tag 0x02 entries, then ints, floats, strings, ...
//                Pool references (tag 0x00) elsewhere in the datatable index this pool.
//   ...          records (rooms, NPCs, items, ...) made of typed values, mostly references into the pool

import { Reader } from './reader.ts';
import { readValue, readValues, TAG, type Value } from './values.ts';

export interface Glyph {
  text: string;
  code: number;
  code2: number;
  flags: number;
  alt: string[];
}

export interface NamedNode {
  node: number;
  hash: bigint;
}

export class Datatable {
  readonly buf: Buffer;
  readonly glyphs: Glyph[] = [];
  readonly audio: number[] = [];
  readonly symbols: string[] = [];
  readonly named: NamedNode[] = [];
  /** byte offset where the undecoded sections after the named nodes start */
  readonly afterHeader: number;
  private poolCache?: Pool;

  constructor(buf: Buffer) {
    this.buf = buf;
    const r = new Reader(buf);
    const nGlyphs = r.varint();
    for (let i = 0; i < nGlyphs; i++) {
      const text = r.bytes(r.u8()).toString('utf8');
      const code = r.u16();
      const code2 = r.u16();
      const flags = r.u8();
      const n = r.u8();
      const alt: string[] = [];
      for (let k = 0; k < n; k++) alt.push(r.bytes(r.u8()).toString('utf8'));
      this.glyphs.push({ text, code, code2, flags, alt });
    }
    const nAudio = r.varint();
    for (let i = 0; i < nAudio; i++) this.audio.push(r.varint());
    const nSymbols = r.varint();
    for (let i = 0; i < nSymbols; i++) this.symbols.push(r.bytes(r.u32()).toString('utf8'));
    const nNamed = r.varint();
    let node = -1;
    for (let i = 0; i < nNamed; i++) {
      node += r.varint() + 1;
      this.named.push({ node, hash: r.u64() });
    }
    this.afterHeader = r.pos;
  }

  /** Decode a string value's char codes through the glyph table. */
  text(chars: number[]): string {
    let s = '';
    for (const c of chars) {
      const g = this.glyphs[c];
      s += g && g.text !== '�' ? g.text : c < 128 ? String.fromCharCode(c) : `{${c}}`;
    }
    return s;
  }

  get pool(): Pool {
    this.poolCache ??= Pool.locate(this);
    return this.poolCache;
  }
}

/**
 * The constant pool. It is found by its shape rather than by offset, so new game builds keep working:
 * a long run of tag 0x02 values immediately followed by int (0x0a) values.
 */
export class Pool {
  readonly start: number;
  readonly values: Value[];
  readonly end: number;
  /** node index of the first value of each tag run */
  readonly firstOfTag = new Map<number, number>();

  private constructor(start: number, values: Value[], end: number) {
    this.start = start;
    this.values = values;
    this.end = end;
    values.forEach((v, i) => {
      if (!this.firstOfTag.has(v.tag)) this.firstOfTag.set(v.tag, i);
    });
  }

  static locate(dt: Datatable): Pool {
    const b = dt.buf;
    // Find the first offset after the header where >= 2000 consecutive tag-0x02 values parse.
    for (let s = dt.afterHeader; s < b.length - 16; s++) {
      if (b[s] !== 0x02) continue;
      const r = new Reader(b, s);
      let n = 0;
      try {
        while (b[r.pos] === 0x02 && n < 2000) {
          readValue(r);
          n++;
        }
      } catch {
        continue;
      }
      if (n < 2000) continue;
      // Walk back while the previous bytes still decode as tag-0x02 values ending exactly here.
      const start = Pool.extendBack(b, s);
      const all = new Reader(b, start);
      const { values } = readValues(all, 10_000_000);
      const ints = values.findIndex((v) => v.tag === TAG.int);
      if (ints <= 0) continue;
      return new Pool(start, values, all.pos);
    }
    throw new Error('datatable constant pool not found');
  }

  private static extendBack(b: Buffer, s: number): number {
    let start = s;
    for (;;) {
      let found = -1;
      // a tag-0x02 value is 2..6 bytes long
      for (let len = 2; len <= 6 && start - len >= 0; len++) {
        const p = start - len;
        if (b[p] !== 0x02) continue;
        const r = new Reader(b, p);
        try {
          readValue(r);
        } catch {
          continue;
        }
        if (r.pos === start) {
          found = p;
          break;
        }
      }
      if (found < 0) return start;
      start = found;
    }
  }

  get(node: number): Value | undefined {
    return this.values[node];
  }

  int(node: number): number | undefined {
    const v = this.values[node];
    return v && v.tag === TAG.int ? v.v[0] : undefined;
  }
}
