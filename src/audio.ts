// Audio (assetBundle8). Every entry starts with
//
//   u8 codec, u8 channels, u32 BE sample count (per channel; equals the datatable's audio table), u16
//
// and the sample rate is 48 kHz. Two codecs are in use. The layouts below were read from the client's loader.
//
// codec 1, Opus (music, long ambiences). The header's u16 is not used for decoding. Then come seek blocks of 16
// packets, 36 bytes each from offset 8: u32 BE offset of the block's first packet, then 16 u16 BE. Entries 0..14
// are the end of packets 0..14 relative to the block offset, and entry 15 is the size of packet 15. Packets are
// plain Opus (48 kHz, one per 960 samples) with the encoder delay already removed.
//
// codec 2, "BSLPC" (sound effects, voices). It is a variable-bit-depth QOA: 4-tap LMS prediction plus quantised
// residuals. Samples come in blocks of 5040 per channel. From offset 8 there is one u32 BE per block:
// value & ~7 = block offset, (value & 7) + 2 = bits per residual (2..8). A block holds, per channel, two
// little-endian u64 words: four i16 history values and four i16 weights, most significant first. Then come u64 LE
// slices, interleaved by channel: 4-bit scale factor (top bits), then floor(60 / bits) residuals of `bits` bits.

import { encodeWav } from './formats/wav.ts';
import { oggOpus } from './formats/ogg.ts';

export const AUDIO_SAMPLE_RATE = 48000;
export const BSLPC_BLOCK = 5040;

export interface AudioHeader {
  codec: number;
  channels: number;
  samples: number;
}

export function audioHeader(d: Buffer): AudioHeader {
  return { codec: d[0]!, channels: d[1]!, samples: d.readUInt32BE(2) };
}

/** Integer scale factor per bit depth (2..8) and 4-bit scale index, matching the client's dequantisation tables. */
const SCALE: Record<number, number[]> = {
  2: [11, 72, 219, 483, 892, 1472, 2249, 3247, 4489, 5998, 7796, 9903, 12342, 15131, 18293, 21845],
  3: [5, 31, 94, 207, 382, 631, 964, 1392, 1924, 2571, 3341, 4244, 5289, 6485, 7840, 9362],
  4: [2, 14, 44, 97, 178, 294, 450, 649, 898, 1200, 1559, 1981, 2468, 3026, 3659, 4369],
  5: [1, 7, 21, 47, 86, 142, 218, 314, 434, 580, 754, 958, 1194, 1464, 1770, 2114],
  6: [1, 3, 10, 23, 42, 70, 107, 155, 214, 286, 371, 472, 588, 721, 871, 1040],
  7: [1, 2, 5, 11, 21, 35, 53, 77, 106, 142, 184, 234, 292, 357, 432, 516],
  8: [1, 2, 3, 6, 10, 17, 26, 38, 53, 71, 92, 117, 145, 178, 215, 257],
};

/**
 * Dequantisation table for a bit depth: index (scale << bits) + code. Codes alternate +/- over n = 2^(bits-1)
 * magnitudes 0.75, 2.5, 4.5, ..., 2n-1.5, 2n-1 (QOA's levels, generalised), times the scale factor, rounded.
 */
const DEQUANT = new Map<number, Int32Array>();
export function dequantTable(bits: number): Int32Array {
  let t = DEQUANT.get(bits);
  if (t) return t;
  const n = 1 << (bits - 1);
  t = new Int32Array(16 << bits);
  for (let s = 0; s < 16; s++) {
    const sf = SCALE[bits]![s]!;
    for (let k = 0; k < n; k++) {
      const level = k === 0 ? 0.75 : k === n - 1 ? 2 * n - 1 : 2 * k + 0.5;
      const v = Math.round(sf * level);
      t[(s << bits) + 2 * k] = v;
      t[(s << bits) + 2 * k + 1] = -v;
    }
  }
  DEQUANT.set(bits, t);
  return t;
}

/** Decode a codec-2 entry to interleaved 16-bit PCM. */
export function decodeBslpc(d: Buffer): Int16Array {
  const { channels, samples } = audioHeader(d);
  const out = new Int16Array(samples * channels);
  const blocks = Math.ceil(samples / BSLPC_BLOCK);
  const h = new Int32Array(4), w = new Int32Array(4);
  const hist = new Int32Array(4 * channels), weights = new Int32Array(4 * channels);
  for (let blk = 0; blk < blocks; blk++) {
    const v = d.readUInt32BE(8 + 4 * blk);
    let p = v & ~7;
    const bits = (v & 7) + 2;
    const table = dequantTable(bits);
    const mask = (1 << bits) - 1;
    const perSlice = Math.floor(60 / bits);
    const start = blk * BSLPC_BLOCK;
    const count = Math.min(BSLPC_BLOCK, samples - start);
    for (let c = 0; c < channels; c++) {
      for (let k = 0; k < 4; k++) hist[c * 4 + k] = d.readInt16LE(p + 6 - 2 * k);
      for (let k = 0; k < 4; k++) weights[c * 4 + k] = d.readInt16LE(p + 14 - 2 * k);
      p += 16;
    }
    for (let pos = 0; pos < count; pos += perSlice) {
      const n = Math.min(perSlice, count - pos);
      for (let c = 0; c < channels; c++) {
        const lo = d.readUInt32LE(p), hi = d.readUInt32LE(p + 4);
        p += 8;
        const base = (hi >>> 28) << bits;
        for (let k = 0; k < 4; k++) {
          h[k] = hist[c * 4 + k]!;
          w[k] = weights[c * 4 + k]!;
        }
        for (let i = 0; i < n; i++) {
          const shift = 60 - bits - i * bits;
          const q = shift >= 32 ? (hi >>> (shift - 32)) & mask : shift + bits <= 32 ? (lo >>> shift) & mask : ((hi << (32 - shift)) | (lo >>> shift)) & mask;
          const dq = table[base + q]!;
          const pred = Math.floor((h[0]! * w[0]! + h[1]! * w[1]! + h[2]! * w[2]! + h[3]! * w[3]!) / 8192);
          let s = pred + dq;
          if (s < -32768) s = -32768;
          else if (s > 32767) s = 32767;
          out[(start + pos + i) * channels + c] = s;
          const delta = dq >> 4;
          for (let k = 0; k < 4; k++) w[k] += h[k]! < 0 ? -delta : delta;
          h[0] = h[1]!;
          h[1] = h[2]!;
          h[2] = h[3]!;
          h[3] = s;
        }
        for (let k = 0; k < 4; k++) {
          hist[c * 4 + k] = h[k]!;
          weights[c * 4 + k] = w[k]!;
        }
      }
    }
  }
  return out;
}

/** Split a codec-1 entry into its Opus packets. */
export function opusPackets(d: Buffer): Buffer[] {
  const { samples } = audioHeader(d);
  const total = Math.ceil(samples / 960);
  const packets: Buffer[] = [];
  for (let blk = 0; packets.length < total; blk++) {
    const e = 8 + 36 * blk;
    const off = d.readUInt32BE(e);
    const u = (k: number) => d.readUInt16BE(e + 4 + 2 * k);
    for (let j = 0; j < 16 && packets.length < total; j++) {
      const start = j === 0 ? 0 : u(j - 1);
      const end = j === 15 ? u(14) + u(15) : u(j);
      packets.push(d.subarray(off + start, off + end));
    }
  }
  return packets;
}

export interface DecodedAudio {
  ext: 'wav' | 'opus';
  data: Buffer;
  header: AudioHeader;
}

/** Codec 2 → WAV; codec 1 → Ogg Opus (lossless repackaging, no re-encode). */
export function convertAudio(d: Buffer): DecodedAudio {
  const header = audioHeader(d);
  if (header.codec === 2) return { ext: 'wav', data: encodeWav(decodeBslpc(d), header.channels, AUDIO_SAMPLE_RATE), header };
  if (header.codec === 1) return { ext: 'opus', data: oggOpus(opusPackets(d), header.channels, header.samples), header };
  throw new Error(`unknown audio codec ${header.codec}`);
}
