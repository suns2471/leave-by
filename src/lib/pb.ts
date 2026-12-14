// Minimal protobuf wire-format reader. The app only needs a handful of
// GTFS-realtime fields, so this replaces a full protobuf runtime.

const utf8 = new TextDecoder();

export class Reader {
  buf: Uint8Array;
  pos: number;
  end: number;

  constructor(buf: Uint8Array, start = 0, end = buf.length) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }

  more(): boolean {
    return this.pos < this.end;
  }

  /** Reads a varint as a signed 64-bit value (exact up to 2^53). */
  varint(): number {
    const buf = this.buf;
    let lo = 0;
    let hi = 0;
    let b = 0;
    for (let i = 0; i < 4; i++) {
      b = buf[this.pos++];
      lo |= (b & 0x7f) << (i * 7);
      if (b < 0x80) return this.check(lo >>> 0);
    }
    b = buf[this.pos++];
    lo |= (b & 0x0f) << 28;
    hi = (b & 0x70) >> 4;
    if (b >= 0x80) {
      for (let i = 0; i < 5; i++) {
        b = buf[this.pos++];
        hi |= (b & 0x7f) << (i * 7 + 3);
        if (b < 0x80) break;
      }
      if (b >= 0x80) throw new Error('protobuf: varint too long');
    }
    lo >>>= 0;
    hi >>>= 0;
    if (hi & 0x80000000) {
      const nlo = (~lo + 1) >>> 0;
      const nhi = (~hi + (nlo === 0 ? 1 : 0)) >>> 0;
      return this.check(-(nhi * 4294967296 + nlo));
    }
    return this.check(hi * 4294967296 + lo);
  }

  private check(v: number): number {
    if (this.pos > this.end) throw new Error('protobuf: truncated message');
    return v;
  }

  /** Returns the next field number and leaves the wire type in `this.wire`. */
  wire = 0;
  field(): number {
    const tag = this.varint();
    this.wire = tag & 7;
    return Math.floor(tag / 8);
  }

  /** A reader over the next length-delimited field. */
  sub(): Reader {
    const len = this.varint();
    const start = this.pos;
    this.pos += len;
    if (len < 0 || this.pos > this.end) throw new Error('protobuf: truncated message');
    return new Reader(this.buf, start, this.pos);
  }

  string(): string {
    const len = this.varint();
    const start = this.pos;
    this.pos += len;
    if (len < 0 || this.pos > this.end) throw new Error('protobuf: truncated message');
    return utf8.decode(this.buf.subarray(start, this.pos));
  }

  /** Skips the field whose tag was just read. */
  skip(): void {
    switch (this.wire) {
      case 0:
        this.varint();
        break;
      case 1:
        this.pos += 8;
        break;
      case 2: {
        const len = this.varint();
        this.pos += len;
        break;
      }
      case 5:
        this.pos += 4;
        break;
      default:
        throw new Error('protobuf: unsupported wire type ' + this.wire);
    }
    if (this.pos > this.end) throw new Error('protobuf: truncated message');
  }
}
