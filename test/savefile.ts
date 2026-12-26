/** テスト用に、Emueraのバイナリ形式のセーブデータを組み立てる */
export class SaveWriter {
	private out: number[] = [];
	public byte(...b: number[]): this { this.out.push(...b); return this; }
	private num(size: number, f: (v: DataView) => void): this { const v = new DataView(new ArrayBuffer(size)); f(v); return this.byte(...new Uint8Array(v.buffer)); }
	public i16(n: number): this { return this.num(2, (v) => v.setInt16(0, n, true)); }
	public i32(n: number): this { return this.num(4, (v) => v.setInt32(0, n, true)); }
	public i64(n: number | bigint): this { return this.num(8, (v) => v.setBigInt64(0, BigInt(n), true)); }
	public str(s: string): this {
		let n = s.length * 2;
		while (n > 127) { this.byte(n & 127 | 128); n >>= 7; }
		this.byte(n);
		for (const c of s.split("")) { const u = c.charCodeAt(0); this.byte(u & 255, u >> 8); }
		return this;
	}
	public name(type: number, name: string): this { return this.byte(type).str(name); }
	public bytes(): Uint8Array<ArrayBuffer> { return new Uint8Array(this.out); }
}
export const header = (magic = 0x0A1A0A0D41524589n) => new SaveWriter().i64(magic).i32(1808).i32(0);
