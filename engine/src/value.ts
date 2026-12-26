import {fail} from "./error";
import type VM from "./vm";

export type Leaf = bigint | string;
export type VarType = "number" | "string";

/** 型と大きさの付いた保存値。userは#DIMで宣言した変数 */
export type Shaped = {type: VarType; dims: number[]; data: unknown[]; user?: boolean};

/** すべての変数の実体。0～3次元、数値/文字列、キャラクタ変数を1クラスで扱う */
export class Cell {
	public data: BigInt64Array | string[] | null = null;
	public size: number;
	public isConst = false;

	public constructor(
		public type: VarType,
		public name: string,
		public dims: number[],
		public isChar = false,
	) {
		this.size = dims.reduce((a, b) => a * b, 1);
	}

	protected alloc(): BigInt64Array | string[] {
		return this.data = this.type === "number" ?
			new BigInt64Array(this.size) :
			new Array<string>(this.size).fill("");
	}

	private offset(index: number[], from: number): number {
		const dims = this.dims;
		const given = index.length - from;
		let off = 0;
		for (let d = 0; d < dims.length; ++d) {
			const i = d < given ? index[from + d] : 0;
			if (!(i >= 0 && i < dims[d])) {
				fail(`変数${this.name}の第${d + 1}引数(${i})が範囲外です(0～${dims[d] - 1})`);
			}
			off = off * dims[d] + i;
		}
		for (let d = dims.length; d < given; ++d) {
			if (index[from + d] !== 0) { fail(`変数${this.name}の引数が多すぎます`); }
		}
		return off;
	}

	/** キャラクタ変数なら対象キャラの実体と添字に変換する */
	private locate(vm: VM, index: number[]): [Cell, number] {
		if (!this.isChar) { return [this, this.offset(index, 0)]; }
		const has = index.length > this.dims.length;
		const no = has ? index[0] : Number(vm.int("TARGET"));
		return [vm.chara(no, this.name).cell(this), this.offset(index, has ? 1 : 0)];
	}

	public get(vm: VM, index: number[]): Leaf {
		if (!this.isChar) {
			const off = this.offset(index, 0);
			return this.data === null ? (this.type === "number" ? 0n : "") : this.data[off];
		}
		const [cell, off] = this.locate(vm, index);
		return cell.at(off);
	}

	public set(vm: VM, value: Leaf, index: number[]): void {
		if (this.isConst) { fail(`定数${this.name}には代入できません`); }
		const [cell, off] = this.locate(vm, index);
		cell.put(off, value);
	}

	public at(off: number): Leaf {
		return this.data === null ? (this.type === "number" ? 0n : "") : this.data[off];
	}

	public put(off: number, value: Leaf): void {
		if (this.type === "number") {
			if (typeof value !== "bigint") { fail(`数値型変数${this.name}に文字列は代入できません`); }
		} else if (typeof value !== "string") {
			value = String(value);
		}
		(this.data ?? this.alloc())[off] = value as never;
	}

	public clear(): this {
		this.data = null;
		return this;
	}

	public load(values: Iterable<[number, Leaf | number]>): this {
		this.data = null;
		for (const [i, v] of values) {
			if (i >= 0 && i < this.size) { this.put(i, typeof v === "number" ? BigInt(v) : v); }
		}
		return this;
	}

	public loadList(values: Array<Leaf | number>): this {
		return this.load(values.entries());
	}

	public fill(value: Leaf, from = 0, to = this.size): void {
		if ((value === 0n || value === "") && from === 0 && to >= this.size) { this.data = null; return; }
		for (let i = Math.max(0, from); i < Math.min(to, this.size); ++i) { this.put(i, value); }
	}

	/** セーブ用: 末尾の初期値を省いたJSON表現 */
	public encode(): unknown {
		if (this.data === null) { return null; }
		const empty: Leaf = this.type === "number" ? 0n : "";
		let end = this.data.length;
		while (end > 0 && this.data[end - 1] === empty) { --end; }
		if (end === 0) { return null; }
		if (this.type === "string") { return (this.data as string[]).slice(0, end); }
		const out: Array<number | string> = [];
		for (let i = 0; i < end; ++i) {
			const v = this.data[i] as bigint;
			const n = Number(v);
			out.push(Number.isSafeInteger(n) ? n : v.toString());
		}
		return out;
	}

	/** Emueraのセーブから変換した値。大きさが違えば重なる部分だけ、型や次元が違えば読まない(本家と同じ) */
	private decodeShaped({type, dims, data}: Shaped): void {
		if (type !== this.type || dims.length !== this.dims.length) { return; }
		if (dims.slice(1).every((d, i) => d === this.dims[i + 1])) { this.decode(data); return; }
		for (let i = 0; i < data.length; ++i) {
			let off = 0;
			let rest = i;
			let scale = 1;
			let inside = true;
			for (let d = dims.length - 1; d >= 0; --d) {
				const x = rest % dims[d];
				rest = Math.floor(rest / dims[d]);
				if (x >= this.dims[d]) { inside = false; break; }
				off += x * scale;
				scale *= this.dims[d];
			}
			if (inside) { this.put(off, type === "number" ? BigInt(data[i] as number | string) : String(data[i])); }
		}
	}

	public decode(value: unknown): void {
		this.data = null;
		if (value !== null && typeof value === "object" && "dims" in value) { this.decodeShaped(value as Shaped); return; }
		if (!Array.isArray(value)) { return; }
		for (let i = 0; i < Math.min(value.length, this.size); ++i) {
			this.put(i, this.type === "number" ? BigInt(value[i]) : String(value[i]));
		}
	}
}

/** RANDやLINECOUNTなど、読むたびに計算する変数 */
export class CalcCell extends Cell {
	public constructor(
		type: VarType, name: string,
		private getter: (vm: VM, index: number[]) => Leaf,
		private setter?: (vm: VM, value: Leaf) => void,
	) { super(type, name, []); }

	public override get(vm: VM, index: number[]): Leaf { return this.getter(vm, index); }
	public override set(vm: VM, value: Leaf): void {
		if (!this.setter) { fail(`変数${this.name}には代入できません`); }
		this.setter(vm, value);
	}
}

/** 1人分のキャラクタ変数 */
export class Character {
	private cells = new Map<string, Cell>();

	public cell(def: Cell): Cell {
		let c = this.cells.get(def.name);
		if (c === undefined) {
			c = new Cell(def.type, def.name, def.dims);
			this.cells.set(def.name, c);
		}
		return c;
	}

	public copyFrom(other: Character): void {
		this.cells = new Map();
		for (const [name, src] of other.cells) {
			const c = new Cell(src.type, name, src.dims);
			c.data = src.data === null ? null : src.data.slice() as Cell["data"];
			this.cells.set(name, c);
		}
	}
}
