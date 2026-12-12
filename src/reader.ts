// Byte reader for the game's formats: big-endian fixed-width numbers and LEB128 varints
// (little-endian groups of 7 bits, high bit = more bytes follow).

export class Reader {
  buf: Buffer;
  pos: number;

  constructor(buf: Buffer, pos = 0) {
    this.buf = buf;
    this.pos = pos;
  }

  get eof(): boolean {
    return this.pos >= this.buf.length;
  }

  u8(): number {
    if (this.pos >= this.buf.length) throw new RangeError(`read past end at ${this.pos}`);
    return this.buf[this.pos++]!;
  }

  u16(): number {
    const v = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }

  u32(): number {
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  i32(): number {
    const v = this.buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  f32(): number {
    const v = this.buf.readFloatBE(this.pos);
    this.pos += 4;
    return v;
  }

  u64(): bigint {
    const v = this.buf.readBigUInt64BE(this.pos);
    this.pos += 8;
    return v;
  }

  /** Unsigned LEB128. Values up to 2^53 are exact. */
  varint(): number {
    let v = 0;
    let scale = 1;
    for (;;) {
      const b = this.u8();
      v += (b & 0x7f) * scale;
      if (!(b & 0x80)) return v;
      scale *= 128;
      if (scale > 2 ** 56) throw new RangeError(`varint too long at ${this.pos}`);
    }
  }

  /** LEB128 holding a 32-bit two's complement value (e.g. -1 = ff ff ff ff 0f). */
  svarint(): number {
    const v = this.varint();
    return v >= 2 ** 31 && v < 2 ** 32 ? v - 2 ** 32 : v;
  }

  bytes(n: number): Buffer {
    if (this.pos + n > this.buf.length) throw new RangeError(`read of ${n} bytes past end at ${this.pos}`);
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}
