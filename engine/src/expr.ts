import {fail} from "./error";
import {byteLen} from "./strutil";
import type {Cell, Leaf} from "./value";
import type VM from "./vm";

export interface Expr { reduce(vm: VM): Leaf }

const wrap = (v: bigint) => BigInt.asIntN(64, v);
const bool = (v: boolean) => v ? 1n : 0n;

export class Const implements Expr {
	public constructor(public value: Leaf) {}
	public reduce(): Leaf { return this.value; }
}

export class Variable implements Expr {
	public name: string;
	private cached?: Cell;
	private resolved = false;

	public constructor(public raw: string, public index: Expr[], public scope?: string) {
		this.name = raw.toUpperCase();
		this.scope = scope?.toUpperCase();
	}

	public getCell(vm: VM): Cell {
		if (this.cached !== undefined) { return this.cached; }
		const [cell, stable] = vm.resolve(this.name, this.scope);
		if (stable) { this.cached = cell; }
		return cell;
	}

	public reduceIndex(vm: VM): number[] {
		const index = this.index;
		const n = index.length;
		const result = new Array<number>(n);
		if (n === 0) { return result; }
		// `ABL:技巧` のような名前添字は初回に番号へ置き換える
		if (!this.resolved) {
			for (let i = 0; i < n; ++i) {
				const e = index[i];
				if (e instanceof Variable && e.index.length === 0 && e.scope == null && !vm.hasVariable(e.name)) {
					index[i] = new Const(vm.nameToIndex(this.name, e.raw, i));
				}
			}
			this.resolved = true;
		}
		for (let i = 0; i < n; ++i) {
			const v = index[i].reduce(vm);
			result[i] = Number(typeof v === "string" ? vm.nameToIndex(this.name, v, i) : v);
		}
		return result;
	}

	public reduce(vm: VM): Leaf { return this.getCell(vm).get(vm, this.reduceIndex(vm)); }
	public assign(vm: VM, value: Leaf): void { this.getCell(vm).set(vm, value, this.reduceIndex(vm)); }
}

export class Binary implements Expr {
	public constructor(public op: string, public left: Expr, public right: Expr) {}

	public reduce(vm: VM): Leaf {
		const l = this.left.reduce(vm);
		switch (this.op) {
			case "&&": if (l === 0n) { return 0n; } break;
			case "!&": if (l === 0n) { return 1n; } break;
			case "||": if (typeof l === "bigint" && l !== 0n) { return 1n; } break;
			case "!|": if (typeof l === "bigint" && l !== 0n) { return 0n; } break;
		}
		const r = this.right.reduce(vm);
		if (typeof l === "bigint" && typeof r === "bigint") {
			switch (this.op) {
				case "+": return wrap(l + r);
				case "-": return wrap(l - r);
				case "*": return wrap(l * r);
				case "/": if (r === 0n) { fail("0で除算しました"); } return l / r;
				case "%": if (r === 0n) { fail("0で除算しました"); } return l % r;
				case "==": return bool(l === r);
				case "!=": return bool(l !== r);
				case "<": return bool(l < r);
				case "<=": return bool(l <= r);
				case ">": return bool(l > r);
				case ">=": return bool(l >= r);
				case "&": return l & r;
				case "|": return l | r;
				case "^": return l ^ r;
				case "<<": return wrap(l << (r & 63n));
				case ">>": return l >> (r & 63n);
				case "&&": case "||": return bool(r !== 0n);
				case "!&": case "!|": return bool(r === 0n);
				case "^^": return bool((l !== 0n) !== (r !== 0n));
			}
		} else if (typeof l === "string" && typeof r === "string") {
			switch (this.op) {
				case "+": return l + r;
				case "==": return bool(l === r);
				case "!=": return bool(l !== r);
				case "<": return bool(l < r);
				case "<=": return bool(l <= r);
				case ">": return bool(l > r);
				case ">=": return bool(l >= r);
			}
		} else if (this.op === "*") {
			const [s, n] = typeof l === "string" ? [l, r as bigint] : [r as string, l];
			// 「桁数 - 文字数」だけ線を引く書き方で、画面を狭くしたせいで止まらないようにする
			if (n < 0n && vm.narrowed) { return ""; }
			if (n < 0n || n >= 10000n) { fail(`文字列に負または10000以上の値(${n})を乗算しようとしました`); }
			return s.repeat(Number(n));
		}
		return fail(`演算子${this.op}の左右の型が正しくありません`);
	}
}

export class Unary implements Expr {
	public constructor(public op: string, public expr: Expr) {}
	public reduce(vm: VM): Leaf {
		const v = this.expr.reduce(vm);
		if (typeof v !== "bigint") { return fail(`単項演算子${this.op}は文字列に使えません`); }
		switch (this.op) {
			case "-": return wrap(-v);
			case "!": return bool(v === 0n);
			case "~": return ~v;
			default: return v;
		}
	}
}

export class IncDec implements Expr {
	public constructor(public target: Variable, public delta: bigint, public postfix: boolean) {}
	public reduce(vm: VM): Leaf {
		const cell = this.target.getCell(vm);
		const index = this.target.reduceIndex(vm);
		const v = cell.get(vm, index);
		if (typeof v !== "bigint") { return fail("++/--は数値型変数にのみ使えます"); }
		const next = wrap(v + this.delta);
		cell.set(vm, next, index);
		return this.postfix ? v : next;
	}
}

export class Ternary implements Expr {
	public constructor(public cond: Expr, public left: Expr, public right: Expr) {}
	public reduce(vm: VM): Leaf {
		const c = this.cond.reduce(vm);
		return (typeof c === "bigint" ? c !== 0n : fail("三項演算子の条件が数値ではありません")) ?
			this.left.reduce(vm) : this.right.reduce(vm);
	}
}

export type FormPart = string | {value: Expr; width?: Expr; left?: boolean};
export class Form implements Expr {
	public constructor(public parts: FormPart[]) {}
	public reduce(vm: VM): string {
		let out = "";
		for (const p of this.parts) {
			if (typeof p === "string") { out += p; continue; }
			let s = String(p.value.reduce(vm));
			if (p.width !== undefined) {
				const pad = Number(p.width.reduce(vm)) - byteLen(s);
				if (pad > 0) { s = p.left ? s + " ".repeat(pad) : " ".repeat(pad) + s; }
			}
			out += s;
		}
		return out;
	}
}

export class Call implements Expr {
	public name: string;
	public constructor(name: string, public arg: Array<Expr | undefined>) { this.name = name.toUpperCase(); }
	public reduce(vm: VM): Leaf { return vm.callMethod(this.name, this.arg); }
}
