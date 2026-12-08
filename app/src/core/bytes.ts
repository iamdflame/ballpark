// The Buffer that Next puts in a browser bundle (buffer 5) cannot read 64-bit integers, and the SDK reads the times in
// Jupiter's result accounts with one. Without this every result looks malformed in the browser, and a market that has
// resolved can never be settled from its page. Import it before reading a result account.
if (typeof Buffer !== 'undefined' && typeof Buffer.prototype.readBigInt64LE !== 'function') {
  Buffer.prototype.readBigInt64LE = function (this: Buffer, offset = 0): bigint {
    return new DataView(this.buffer, this.byteOffset, this.byteLength).getBigInt64(offset, true);
  };
}
export {};
