// Images (assetBundle3).
//
// An entry holds one or more zstd frames (an image and its mip levels, or several images) and, after the last
// frame, 13 bytes per frame:  u8 format, u16 width, u16 height, u32 offset, u32 length (offset/length locate
// the frame inside the entry). Entries with a single frame and no table are not images (layout data).

import { Reader } from './reader.ts';
import { isZstd, zstd, type GameFiles } from './bundles.ts';
import { decodeGame, dataSize, type BcFormat } from './formats/bcn.ts';
import { encodePng } from './formats/png.ts';

export const IMAGE_FORMATS: Record<number, BcFormat> = {
  0x16: 'rgba',
  0x22: 'bc4',
  0x24: 'bc5', // two channels (luminance, alpha?)
  0x25: 'bc5s', // two-channel signed: normal maps
  0x26: 'bc1',
  0x28: 'bc3',
};

export interface SubImage {
  format: number;
  width: number;
  height: number;
  offset: number;
  length: number;
}

export interface ImageEntry {
  index: number;
  images: SubImage[];
}

/** Parse the trailing table of an assetBundle3 entry; null when the entry is not an image set. */
export function parseImageEntry(index: number, stored: Buffer): ImageEntry | null {
  if (stored.length < 13) return null;
  const last = stored.length - 13;
  const off = stored.readUInt32BE(last + 5), len = stored.readUInt32BE(last + 9);
  const tableStart = off + len;
  const n = (stored.length - tableStart) / 13;
  if (!Number.isInteger(n) || n < 1 || tableStart > stored.length) return null;
  const r = new Reader(stored, tableStart);
  const images: SubImage[] = [];
  for (let i = 0; i < n; i++) {
    const img = { format: r.u8(), width: r.u16(), height: r.u16(), offset: r.u32(), length: r.u32() };
    if (img.offset + img.length > tableStart) return null;
    images.push(img);
  }
  return { index, images };
}

export function subImageData(stored: Buffer, img: SubImage): Buffer {
  const blob = stored.subarray(img.offset, img.offset + img.length);
  return isZstd(blob) ? zstd(blob) : blob;
}

/** Decode one sub-image to RGBA8, or null when its format is unknown. */
export function subImageRgba(stored: Buffer, img: SubImage): Uint8Array | null {
  const fmt = IMAGE_FORMATS[img.format];
  if (!fmt) return null;
  const data = subImageData(stored, img);
  if (data.length < dataSize(fmt, img.width, img.height)) return null;
  return decodeGame(fmt, img.width, img.height, data);
}

/** Decode one sub-image to PNG, or null when its format is unknown. */
export function subImagePng(stored: Buffer, img: SubImage): Buffer | null {
  const rgba = subImageRgba(stored, img);
  return rgba && encodePng(img.width, img.height, rgba);
}

/** WebP settings: quality 90 keeps the (already block-compressed) textures visually identical at ~1/4 of PNG. */
export const WEBP = { quality: 90, alphaQuality: 100, effort: 4 };

/** Decode one sub-image to WebP (via sharp), or null when its format is unknown. */
export async function subImageWebp(stored: Buffer, img: SubImage): Promise<Buffer | null> {
  const rgba = subImageRgba(stored, img);
  if (!rgba) return null;
  const { default: sharp } = await import('sharp');
  return sharp(rgba, { raw: { width: img.width, height: img.height, channels: 4 } }).webp(WEBP).toBuffer();
}

export function* imageEntries(files: GameFiles): Generator<{ entry: ImageEntry | null; stored: Buffer; index: number }> {
  const b = files.bundle(3);
  for (let i = 0; i < b.count; i++) {
    const stored = b.stored(i);
    yield { entry: parseImageEntry(i, stored), stored, index: i };
  }
}
