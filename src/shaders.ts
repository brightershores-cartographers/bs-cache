// Compiled shaders (assetBundle4: pixel, assetBundle7: vertex): u8 count, then per shader a u32 LE size and a
// DXBC blob.

import { Reader } from './reader.ts';

export function splitShaders(entry: Buffer): Buffer[] {
  const r = new Reader(entry);
  const n = r.u8();
  const out: Buffer[] = [];
  for (let i = 0; i < n; i++) {
    const size = entry.readUInt32LE(r.pos);
    r.pos += 4;
    out.push(r.bytes(size));
  }
  if (!r.eof) throw new Error(`shader entry has ${entry.length - r.pos} trailing bytes`);
  return out;
}
