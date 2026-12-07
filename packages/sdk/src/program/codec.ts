// Minimal borsh reader/writer for the Ballpark program's accounts, instruction args and events.
// u64/i64 are bigint so no amount ever loses precision.
import { PublicKey } from '@solana/web3.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export class BorshWriter {
  private chunks: Uint8Array[] = [];
  private length = 0;

  private push(bytes: Uint8Array): this {
    this.chunks.push(bytes);
    this.length += bytes.length;
    return this;
  }

  private fixed(size: number, write: (dv: DataView) => void): this {
    const b = new Uint8Array(size);
    write(new DataView(b.buffer));
    return this.push(b);
  }

  bytes(b: Uint8Array): this {
    return this.push(Uint8Array.from(b));
  }

  u8(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xff) throw new RangeError(`u8 out of range: ${v}`);
    return this.fixed(1, (dv) => dv.setUint8(0, v));
  }

  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }

  u16(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new RangeError(`u16 out of range: ${v}`);
    return this.fixed(2, (dv) => dv.setUint16(0, v, true));
  }

  u32(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new RangeError(`u32 out of range: ${v}`);
    return this.fixed(4, (dv) => dv.setUint32(0, v, true));
  }

  u64(v: bigint | number): this {
    const b = BigInt(v);
    if (b < 0n || b > 0xffffffffffffffffn) throw new RangeError(`u64 out of range: ${v}`);
    return this.fixed(8, (dv) => dv.setBigUint64(0, b, true));
  }

  i64(v: bigint | number): this {
    const b = BigInt(v);
    if (b < -(1n << 63n) || b >= 1n << 63n) throw new RangeError(`i64 out of range: ${v}`);
    return this.fixed(8, (dv) => dv.setBigInt64(0, b, true));
  }

  pubkey(k: PublicKey): this {
    return this.push(k.toBytes());
  }

  string(s: string): this {
    const b = textEncoder.encode(s);
    return this.u32(b.length).push(b);
  }

  vec<T>(items: readonly T[], write: (w: this, item: T) => void): this {
    this.u32(items.length);
    for (const item of items) write(this, item);
    return this;
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

export class BorshReader {
  private readonly data: Uint8Array;
  private readonly dv: DataView;
  offset: number;

  constructor(data: Uint8Array, offset = 0) {
    this.data = data;
    this.dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.offset = offset;
  }

  private need(n: number): number {
    const at = this.offset;
    if (at + n > this.data.length) throw new RangeError(`borsh: read of ${n} bytes at ${at} past end ${this.data.length}`);
    this.offset += n;
    return at;
  }

  u8(): number {
    return this.dv.getUint8(this.need(1));
  }

  bool(): boolean {
    const v = this.u8();
    if (v > 1) throw new RangeError(`borsh: invalid bool ${v}`);
    return v === 1;
  }

  u16(): number {
    return this.dv.getUint16(this.need(2), true);
  }

  u32(): number {
    return this.dv.getUint32(this.need(4), true);
  }

  u64(): bigint {
    return this.dv.getBigUint64(this.need(8), true);
  }

  i64(): bigint {
    return this.dv.getBigInt64(this.need(8), true);
  }

  pubkey(): PublicKey {
    const at = this.need(32);
    return new PublicKey(this.data.slice(at, at + 32));
  }

  string(): string {
    const n = this.u32();
    const at = this.need(n);
    return textDecoder.decode(this.data.subarray(at, at + n));
  }

  vec<T>(read: (r: this) => T): T[] {
    const n = this.u32();
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read(this));
    return out;
  }
}

export function bytesEqual(a: Uint8Array, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
