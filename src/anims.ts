// Animations (assetBundle1): one track per bone of the rig they drive (track i = bone i).
//
//   u8 trackCount
//   per track:  u8 present (0 = no track for this bone)
//               u8 kind (always 0x14)
//               varint duration in ms
//               varint nS, then nS*3 f32 BE scale keys, planar (all x, then all y, then all z)
//               varint nR, then nR*4 varints rotation keys, planar (x, y, z, w): zigzag deltas accumulated in int16,
//                      value / 32767
//               varint nT, then nT*3 f32 BE translation keys, planar
// A channel has either 1 key (constant) or one key per frame; frames are evenly spaced over the duration
// (1200 ms -> 61 keys, i.e. 50 fps). Values are local to the bone, like the rig's TRS.

import { Reader } from './reader.ts';

export interface Track {
  durationMs: number;
  /** keys as [x, y, z] / [x, y, z, w] */
  scale: number[][];
  rotation: number[][];
  translation: number[][];
}

export interface Animation {
  durationMs: number;
  tracks: (Track | null)[];
}

const zigzag = (v: number) => (v & 1 ? -(v + 1) / 2 : v / 2);

function planarFloats(r: Reader, n: number, dims: number): number[][] {
  const out = Array.from({ length: n }, () => new Array<number>(dims));
  for (let c = 0; c < dims; c++) for (let k = 0; k < n; k++) out[k]![c] = r.f32();
  return out;
}

export function parseAnimation(d: Buffer): Animation {
  const r = new Reader(d);
  const n = r.u8();
  const tracks: (Track | null)[] = [];
  let durationMs = 0;
  for (let i = 0; i < n; i++) {
    if (!r.u8()) {
      tracks.push(null);
      continue;
    }
    r.u8(); // kind
    const dur = r.varint();
    durationMs = Math.max(durationMs, dur);
    const scale = planarFloats(r, r.varint(), 3);
    const nr = r.varint();
    const rotation = Array.from({ length: nr }, () => [0, 0, 0, 0]);
    for (let c = 0; c < 4; c++) {
      let acc = 0;
      for (let k = 0; k < nr; k++) {
        acc = ((acc + zigzag(r.varint())) << 16) >> 16;
        rotation[k]![c] = acc / 32767;
      }
    }
    for (const q of rotation) {
      const l = Math.hypot(...q) || 1;
      for (let c = 0; c < 4; c++) q[c]! /= l;
    }
    const translation = planarFloats(r, r.varint(), 3);
    tracks.push({ durationMs: dur, scale, rotation, translation });
  }
  if (!r.eof) throw new Error(`animation has ${d.length - r.pos} trailing bytes`);
  return { durationMs, tracks };
}

/** Key times in seconds for a channel with `count` keys. */
export function keyTimes(durationMs: number, count: number): number[] {
  if (count <= 1) return [0];
  return Array.from({ length: count }, (_, k) => (k * durationMs) / (count - 1) / 1000);
}
