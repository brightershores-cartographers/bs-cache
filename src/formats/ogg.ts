// Ogg Opus muxer (RFC 7845): wraps raw Opus packets so standard players and ffmpeg can read them.

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function crc(b: Buffer): number {
  let c = 0;
  for (let i = 0; i < b.length; i++) c = ((c << 8) ^ CRC[((c >>> 24) ^ b[i]!) & 0xff]!) >>> 0;
  return c;
}

function page(serial: number, seq: number, granule: bigint, flags: number, packets: Buffer[]): Buffer {
  const lacing: number[] = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
  }
  if (lacing.length > 255) throw new Error('too many segments for one Ogg page');
  const head = Buffer.alloc(27 + lacing.length);
  head.write('OggS', 0, 'ascii');
  head[4] = 0;
  head[5] = flags;
  head.writeBigInt64LE(granule, 6);
  head.writeUInt32LE(serial, 14);
  head.writeUInt32LE(seq, 18);
  head[26] = lacing.length;
  lacing.forEach((l, i) => (head[27 + i] = l));
  const out = Buffer.concat([head, ...packets]);
  out.writeUInt32LE(crc(out), 22);
  return out;
}

/** Samples (at 48 kHz) in one Opus packet, from its TOC byte (RFC 6716 §3.1). */
export function opusPacketSamples(p: Buffer): number {
  const toc = p[0]!;
  const config = toc >> 3;
  const frame =
    config < 12 ? [480, 960, 1920, 2880][config & 3]! : config < 16 ? [480, 960][config & 1]! : [120, 240, 480, 960][config & 3]!;
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? (p[1]! & 0x3f) : 2;
  return frame * frames;
}

/**
 * @param totalSamples exact length; the end of the last page is trimmed to it
 * @param preSkip samples to drop at the start (0 when the encoder delay was already removed)
 */
export function oggOpus(packets: Buffer[], channels: number, totalSamples: number, preSkip = 0, sampleRate = 48000): Buffer {
  const serial = 0x42530001;
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0, 'ascii');
  head[8] = 1;
  head[9] = channels;
  head.writeUInt16LE(preSkip, 10);
  head.writeUInt32LE(sampleRate, 12);
  head.writeInt16LE(0, 16);
  head[18] = 0;
  const vendor = Buffer.from('bs-cache');
  const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
  tags.write('OpusTags', 0, 'ascii');
  tags.writeUInt32LE(vendor.length, 8);
  vendor.copy(tags, 12);
  tags.writeUInt32LE(0, 12 + vendor.length);
  const pages = [page(serial, 0, 0n, 2, [head]), page(serial, 1, 0n, 0, [tags])];
  let seq = 2;
  let granule = 0;
  const end = totalSamples + preSkip;
  for (let i = 0; i < packets.length; ) {
    const batch: Buffer[] = [];
    let segs = 0;
    while (i < packets.length) {
      const s = Math.floor(packets[i]!.length / 255) + 1;
      if (segs + s > 255 || batch.length >= 50) break;
      batch.push(packets[i]!);
      granule += opusPacketSamples(packets[i]!);
      segs += s;
      i++;
    }
    const last = i >= packets.length;
    pages.push(page(serial, seq++, BigInt(last ? Math.min(granule, end) : granule), last ? 4 : 0, batch));
  }
  return Buffer.concat(pages);
}
