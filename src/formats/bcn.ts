// Block-compressed texture decoders (BC1, BC3, BC4, BC5) to RGBA8.

function rgb565(c: number): [number, number, number] {
  const r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

/** Colour part of a BC1/BC3 block at `o`, written into 16 RGBA texels. */
function colorBlock(src: Uint8Array, o: number, out: Uint8Array, bc1: boolean): void {
  const c0 = src[o]! | (src[o + 1]! << 8);
  const c1 = src[o + 2]! | (src[o + 3]! << 8);
  const p0 = rgb565(c0), p1 = rgb565(c1);
  const pal: number[][] = [[...p0, 255], [...p1, 255]];
  if (c0 > c1 || !bc1) {
    pal.push([0, 1, 2].map((k) => ((2 * p0[k]! + p1[k]!) / 3) | 0).concat(255));
    pal.push([0, 1, 2].map((k) => ((p0[k]! + 2 * p1[k]!) / 3) | 0).concat(255));
  } else {
    pal.push([0, 1, 2].map((k) => ((p0[k]! + p1[k]!) / 2) | 0).concat(255));
    pal.push([0, 0, 0, 0]);
  }
  const bits = src[o + 4]! | (src[o + 5]! << 8) | (src[o + 6]! << 16) | (src[o + 7]! << 24);
  for (let i = 0; i < 16; i++) {
    const p = pal[(bits >>> (2 * i)) & 3]!;
    out.set(p, i * 4);
  }
}

/** 8-bit channel block (BC4 / BC3 alpha / BC5 halves) at `o`, writing channel `ch` of 16 RGBA texels. */
function channelBlock(src: Uint8Array, o: number, out: Uint8Array, ch: number, signed = false): void {
  if (signed) return signedChannelBlock(src, o, out, ch);
  const a0 = src[o]!, a1 = src[o + 1]!;
  const pal = [a0, a1];
  if (a0 > a1) for (let k = 1; k <= 6; k++) pal.push((((7 - k) * a0 + k * a1) / 7) | 0);
  else {
    for (let k = 1; k <= 4; k++) pal.push((((5 - k) * a0 + k * a1) / 5) | 0);
    pal.push(0, 255);
  }
  // 48 bits of 3-bit indices
  const lo = src[o + 2]! | (src[o + 3]! << 8) | (src[o + 4]! << 16);
  const hi = src[o + 5]! | (src[o + 6]! << 8) | (src[o + 7]! << 16);
  for (let i = 0; i < 16; i++) {
    const idx = i < 8 ? (lo >> (3 * i)) & 7 : (hi >> (3 * (i - 8))) & 7;
    out[i * 4 + ch] = pal[idx]!;
  }
}

/** SNORM variant: endpoints are int8, interpolated in signed space, written back biased by 128. */
function signedChannelBlock(src: Uint8Array, o: number, out: Uint8Array, ch: number): void {
  const s8 = (b: number) => (b > 127 ? b - 256 : b);
  const a0 = Math.max(-127, s8(src[o]!)), a1 = Math.max(-127, s8(src[o + 1]!));
  const pal = [a0, a1];
  if (a0 > a1) for (let k = 1; k <= 6; k++) pal.push(Math.round(((7 - k) * a0 + k * a1) / 7));
  else {
    for (let k = 1; k <= 4; k++) pal.push(Math.round(((5 - k) * a0 + k * a1) / 5));
    pal.push(-127, 127);
  }
  const lo = src[o + 2]! | (src[o + 3]! << 8) | (src[o + 4]! << 16);
  const hi = src[o + 5]! | (src[o + 6]! << 8) | (src[o + 7]! << 16);
  for (let i = 0; i < 16; i++) {
    const idx = i < 8 ? (lo >> (3 * i)) & 7 : (hi >> (3 * (i - 8))) & 7;
    out[i * 4 + ch] = pal[idx]! + 128;
  }
}

export type BcFormat = 'bc1' | 'bc3' | 'bc4' | 'bc5' | 'bc5s' | 'rgba' | 'r8';

export const BLOCK_BYTES: Record<BcFormat, number> = { bc1: 8, bc3: 16, bc4: 8, bc5: 16, bc5s: 16, rgba: 0, r8: 0 };

/** Bytes needed for a w x h image in this format. */
export function dataSize(fmt: BcFormat, w: number, h: number): number {
  if (fmt === 'rgba') return w * h * 4;
  if (fmt === 'r8') return w * h;
  return Math.ceil(w / 4) * Math.ceil(h / 4) * BLOCK_BYTES[fmt];
}

/**
 * The game does not store blocks whole: each block field is stored as its own stream (all blocks' endpoints,
 * then all blocks' indices), which compresses better. Fields are listed as [offset in a standard block, size],
 * in stream order. BC1 and BC4 are certain; BC5 and BC3 picked by image smoothness over sample textures.
 */
const STREAMS: Partial<Record<BcFormat, [number, number][]>> = {
  bc1: [[0, 4], [4, 4]],
  bc4: [[0, 2], [2, 6]],
  bc5: [[0, 2], [8, 2], [2, 6], [10, 6]],
  bc5s: [[0, 2], [8, 2], [2, 6], [10, 6]],
  bc3: [[0, 2], [8, 4], [2, 6], [12, 4]],
};

/** Rebuild standard interleaved blocks from the game's per-field streams. */
export function unsplit(fmt: BcFormat, src: Uint8Array): Uint8Array {
  const fields = STREAMS[fmt];
  if (!fields) return src;
  const bs = BLOCK_BYTES[fmt];
  const n = Math.floor(src.length / bs);
  const out = new Uint8Array(n * bs);
  let p = 0;
  for (const [off, size] of fields) {
    for (let k = 0; k < n; k++) out.set(src.subarray(p + k * size, p + (k + 1) * size), k * bs + off);
    p += n * size;
  }
  return out;
}

/** Decode game-layout data (see unsplit) to RGBA8. */
export function decodeGame(fmt: BcFormat, w: number, h: number, src: Uint8Array): Uint8Array {
  return decode(fmt, w, h, unsplit(fmt, src));
}

export function decode(fmt: BcFormat, w: number, h: number, src: Uint8Array): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  if (fmt === 'rgba') {
    out.set(src.subarray(0, w * h * 4));
    return out;
  }
  if (fmt === 'r8') {
    for (let i = 0; i < w * h; i++) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = src[i]!;
      out[i * 4 + 3] = 255;
    }
    return out;
  }
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const bytes = BLOCK_BYTES[fmt];
  const texels = new Uint8Array(64);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * bytes;
      if (o + bytes > src.length) continue;
      texels.fill(0);
      switch (fmt) {
        case 'bc1':
          colorBlock(src, o, texels, true);
          break;
        case 'bc3':
          colorBlock(src, o + 8, texels, false);
          channelBlock(src, o, texels, 3);
          break;
        case 'bc4':
          channelBlock(src, o, texels, 0);
          for (let i = 0; i < 16; i++) {
            texels[i * 4 + 1] = texels[i * 4 + 2] = texels[i * 4]!;
            texels[i * 4 + 3] = 255;
          }
          break;
        case 'bc5':
        case 'bc5s':
          channelBlock(src, o, texels, 0, fmt === 'bc5s');
          channelBlock(src, o + 8, texels, 1, fmt === 'bc5s');
          for (let i = 0; i < 16; i++) {
            texels[i * 4 + 2] = 0;
            texels[i * 4 + 3] = 255;
          }
          break;
      }
      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= h) break;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= w) break;
          out.set(texels.subarray((py * 4 + px) * 4, (py * 4 + px) * 4 + 4), (y * w + x) * 4);
        }
      }
    }
  }
  return out;
}
