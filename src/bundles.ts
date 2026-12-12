// Container layer of the nine asset bundles shipped next to the client.
//
// assetBundle0      one zstd frame (the datatable).
// assetBundle1..8   u32 BE length of a zstd-compressed header, the header, then the entries back to back.
//                   Header (decompressed): varint count, then count varints = stored size of each entry.
//                   Entries of bundles 1, 2, 4, 5, 6, 7 are one zstd frame each.
//                   Entries of bundle 3 are several zstd frames followed by 13 bytes of metadata per frame.
//                   Entries of bundle 8 are stored as-is (audio).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Reader } from './reader.ts';

export const BUNDLE_NAMES: Record<number, string> = {
  0: 'datatable',
  1: 'animations',
  2: 'metadata',
  3: 'images',
  4: 'pixel-shaders',
  5: 'meshes',
  6: 'rigs',
  7: 'vertex-shaders',
  8: 'audio',
};

const ZSTD_MAGIC = 0xfd2fb528;

export function isZstd(b: Buffer): boolean {
  return b.length >= 4 && b.readUInt32LE(0) === ZSTD_MAGIC;
}

export function zstd(b: Buffer): Buffer {
  return zlib.zstdDecompressSync(b);
}

export interface EntrySpan {
  start: number;
  end: number;
}

export class Bundle {
  readonly index: number;
  readonly file: string;
  readonly buf: Buffer;
  readonly entries: EntrySpan[];

  constructor(index: number, file: string) {
    this.index = index;
    this.file = file;
    this.buf = fs.readFileSync(file);
    if (index === 0) {
      this.entries = [{ start: 0, end: this.buf.length }];
      return;
    }
    const headLen = this.buf.readUInt32BE(0);
    const head = new Reader(zstd(this.buf.subarray(4, 4 + headLen)));
    const count = head.varint();
    this.entries = [];
    let off = 4 + headLen;
    for (let i = 0; i < count; i++) {
      const size = head.varint();
      this.entries.push({ start: off, end: off + size });
      off += size;
    }
    if (off !== this.buf.length) throw new Error(`${file}: entries end at ${off}, file is ${this.buf.length} bytes`);
  }

  get count(): number {
    return this.entries.length;
  }

  /** Bytes of an entry as stored in the file. */
  stored(i: number): Buffer {
    const e = this.entries[i];
    if (!e) throw new RangeError(`assetBundle${this.index} has no entry ${i}`);
    return this.buf.subarray(e.start, e.end);
  }

  /** Decompressed entry. Bundle 3 entries are returned as stored (see images.ts). */
  data(i: number): Buffer {
    const raw = this.stored(i);
    if (this.index === 3 || this.index === 8) return raw;
    return isZstd(raw) ? zstd(raw) : raw;
  }
}

export class GameFiles {
  readonly dir: string;
  private cache = new Map<number, Bundle>();

  constructor(dir: string) {
    this.dir = dir;
    if (!fs.existsSync(path.join(dir, 'assetBundle0'))) {
      throw new Error(`no assetBundle0 in ${dir} (pass the Brighter Shores install folder)`);
    }
  }

  bundle(i: number): Bundle {
    let b = this.cache.get(i);
    if (!b) {
      b = new Bundle(i, path.join(this.dir, `assetBundle${i}`));
      this.cache.set(i, b);
    }
    return b;
  }

  /** The datatable (assetBundle0), decompressed. */
  datatable(): Buffer {
    return zstd(this.bundle(0).buf);
  }
}

/** Default Steam install folder on Windows. */
export const DEFAULT_GAME_DIR = 'C:/Program Files (x86)/Steam/steamapps/common/Brighter Shores';
