// Rigs (assetBundle6): skeletons in depth-first order, big-endian floats.
//
// Per bone, 88 bytes then a u8:
//   f32 x12  local transform, 3x4 row-major (rotation*scale | translation)
//   f32 x3   scale
//   f32 x4   rotation quaternion (x, y, z, w)
//   f32 x3   translation
//   u8       number of children (the next bones in depth-first order)
// The 3x4 matrix equals the TRS fields; world (bind) transforms are the product along the parent chain and share
// the space of the skinned mesh vertices (assetBundle5, stride 36).

import { Reader } from './reader.ts';

export interface Bone {
  parent: number;
  children: number;
  /** local 3x4 row-major */
  matrix: number[];
  scale: [number, number, number];
  rotation: [number, number, number, number];
  translation: [number, number, number];
}

export interface Rig {
  bones: Bone[];
  /** world (bind pose) 3x4 row-major per bone */
  world: number[][];
}

export function parseRig(d: Buffer): Rig {
  const r = new Reader(d);
  const raw: Omit<Bone, 'parent'>[] = [];
  while (!r.eof) {
    const f: number[] = [];
    for (let i = 0; i < 22; i++) f.push(r.f32());
    raw.push({
      matrix: f.slice(0, 12),
      scale: f.slice(12, 15) as Bone['scale'],
      rotation: f.slice(15, 19) as Bone['rotation'],
      translation: f.slice(19, 22) as Bone['translation'],
      children: r.u8(),
    });
  }
  const bones: Bone[] = [];
  const stack: { i: number; left: number }[] = [];
  raw.forEach((b, i) => {
    while (stack.length && stack.at(-1)!.left === 0) stack.pop();
    const top = stack.at(-1);
    if (top) top.left--;
    bones.push({ ...b, parent: top ? top.i : -1 });
    stack.push({ i, left: b.children });
  });
  const world: number[][] = [];
  bones.forEach((b, i) => world.push(b.parent < 0 ? b.matrix : mul34(world[b.parent]!, b.matrix)));
  return { bones, world };
}

/** a * b for 3x4 row-major affine matrices */
export function mul34(a: number[], b: number[]): number[] {
  const r: number[] = [];
  for (let row = 0; row < 3; row++)
    for (let c = 0; c < 4; c++) {
      let s = c === 3 ? a[row * 4 + 3]! : 0;
      for (let k = 0; k < 3; k++) s += a[row * 4 + k]! * b[k * 4 + c]!;
      r.push(s);
    }
  return r;
}

/** inverse of a 3x4 affine matrix */
export function invert34(m: number[]): number[] {
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = m as [number, number, number, number, number, number, number, number, number, number, number, number];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const inv = [
    A, -(b * i - c * h), b * f - c * e,
    B, a * i - c * g, -(a * f - c * d),
    C, -(a * h - b * g), a * e - b * d,
  ].map((x) => x / det) as number[];
  const t = [tx, ty, tz];
  const r: number[] = [];
  for (let row = 0; row < 3; row++) {
    const k = row * 3;
    r.push(inv[k]!, inv[k + 1]!, inv[k + 2]!, -(inv[k]! * t[0]! + inv[k + 1]! * t[1]! + inv[k + 2]! * t[2]!));
  }
  return r;
}
