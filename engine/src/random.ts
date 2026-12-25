// Mulberry32 PRNG
// https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
export default class PRNG {
	public state = Math.floor(Math.random() * 2 ** 32);

	public next(): number {
		this.state = (this.state + 0x6D2B79F5) >>> 0;
		let z = this.state;
		z = Math.imul(z ^ z >>> 15, z | 1);
		z ^= z + Math.imul(z ^ z >>> 7, z | 61);
		return (z ^ z >>> 14) >>> 0;
	}
	/** 0以上max未満 */
	public below(max: number): number { return Math.floor(this.next() / 2 ** 32 * max); }
	public big(max: bigint): bigint {
		if (max <= 0xFFFFFFFFn) { return BigInt(this.below(Number(max))); }
		return ((BigInt(this.next()) << 32n) | BigInt(this.next())) % max;
	}
}
