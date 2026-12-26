import {fail, type Line} from "./error";
import {Const, type Expr, Variable} from "./expr";
import {parseThunk} from "./parser/erb";
import ExprParser from "./parser/expr";
import {buildDim, type FnProperty, parseDim} from "./property";
import type {EraGenerator} from "./statement";
import type Thunk from "./thunk";
import {Cell, type Leaf} from "./value";
import type VM from "./vm";

export type Arg = Leaf | Cell | undefined;

export default class Fn {
	public arg: Array<[Variable, Expr | null]> = [];
	public prop: FnProperty = {dims: [], order: null, only: false, single: false, method: null};
	/** LOCALなど、呼び出しをまたいで残る変数 */
	public statics = new Map<string, Cell>();
	/** 関数内の#DIM変数と、その初期値 */
	private owned: Array<[Cell, Cell["data"]]> = [];
	private refs = new Set<string>();
	private dynamics: FnProperty["dims"] = [];
	private body?: Thunk;
	private prepared = false;

	public constructor(public name: string, public head: Line, propLines: Line[], private lines: Line[], onError?: (l: Line, message: string) => void) {
		for (const l of propLines) {
			// #の行が読めなくても、本家と同じく関数そのものは残す
			try { this.parseProperty(l); } catch (e) { if (onError) { onError(l, (e as Error).message); } else { throw e; } }
		}
		this.parseArgs();
	}

	private parseArgs() {
		const p = new ExprParser(this.head.text.slice(1));
		p.ident();
		const paren = p.eat("(");
		if (!paren) { p.eat(","); }
		while (!p.eof() && !(paren && p.eat(")"))) {
			const v = p.variable();
			this.arg.push([v, p.eat("=") ? p.expr() : null]);
			if (!p.eat(",") && !paren) { break; }
		}
	}

	private parseProperty(l: Line) {
		const m = /^#[\s　]*([A-Za-z]+)[\s　]*(.*)$/.exec(l.text);
		if (m == null) { return; }
		const prop = this.prop;
		switch (m[1].toUpperCase()) {
			case "DIM": prop.dims.push(parseDim("number", m[2])); break;
			case "DIMS": prop.dims.push(parseDim("string", m[2])); break;
			case "PRI": prop.order = "PRI"; break;
			case "LATER": prop.order = "LATER"; break;
			case "ONLY": prop.only = true; break;
			case "SINGLE": prop.single = true; break;
			case "FUNCTION": prop.method = "number"; break;
			case "FUNCTIONS": prop.method = "string"; break;
			case "LOCALSIZE": prop.localSize = new ExprParser(m[2]).expr(); break;
			case "LOCALSSIZE": prop.localsSize = new ExprParser(m[2]).expr(); break;
		}
	}

	/** 本体の構文解析は最初に呼ばれるまで遅延する(大規模ゲームの起動時間対策) */
	public get thunk(): Thunk {
		if (this.body === undefined) {
			this.body = parseThunk(this.lines, this.head);
			this.body.labelMap.set("", 0); // RESTARTの戻り先
		}
		return this.body;
	}

	/** 互換チェック用に、呼び出し時に作られる変数の仮の実体を返す */
	public placeholders(vm: VM): Array<[string, Cell]> {
		return this.prop.dims.filter((d) => d.flags.has("REF") || d.flags.has("DYNAMIC")).map((d) => [
			d.name, d.flags.has("REF") ? new Cell(d.type, d.name, d.size.length > 0 ? d.size.map(() => 1) : [1]) : buildDim(vm, d),
		]);
	}

	public prepare(vm: VM): void {
		if (this.prepared) { return; }
		this.prepared = true;
		vm.pushContext(this);
		for (const d of this.prop.dims) {
			if (d.flags.has("REF")) { this.refs.add(d.name); }
			else if (d.flags.has("DYNAMIC")) { this.dynamics.push(d); }
			else {
				const cell = buildDim(vm, d);
				this.statics.set(d.name, cell);
				if (!cell.isConst) { this.owned.push([cell, cell.data?.slice() as Cell["data"] ?? null]); }
			}
		}
		vm.popContext();
	}

	/** ロードやRESETDATAの時に、呼び出しをまたいで残る変数を初期値に戻す */
	public resetStatics(): void {
		for (const n of ["LOCAL", "LOCALS", "ARG", "ARGS"]) { this.statics.get(n)?.clear(); }
		for (const [cell, initial] of this.owned) { cell.data = initial?.slice() as Cell["data"] ?? null; }
	}

	public isDynamic(name: string): boolean {
		return this.refs.has(name) || this.dynamics.some((d) => d.name === name);
	}

	/** 呼び出し側の文脈で引数を評価する */
	public evalArgs(vm: VM, exprs: Array<Expr | undefined>): Arg[] {
		this.prepare(vm);
		if (exprs.length > this.arg.length) {
			fail(`関数@${this.name}の引数が多すぎます(${this.arg.length}個まで)`);
		}
		return exprs.map((e, i) => {
			if (!this.refs.has(this.arg[i][0].name)) { return e?.reduce(vm); }
			return e instanceof Variable ? e.getCell(vm) : fail(`関数@${this.name}の第${i + 1}引数には変数が必要です`);
		});
	}

	private enter(vm: VM, args: Arg[]): void {
		this.prepare(vm);
		const ctx = vm.pushContext(this);
		if (this.dynamics.length > 0) {
			for (const d of this.dynamics) { ctx.dynamic.set(d.name, buildDim(vm, d)); }
		}
		for (let i = 0; i < this.arg.length; ++i) {
			const [dest, def] = this.arg[i];
			let v = args[i];
			if (typeof v === "object") { ctx.dynamic.set(dest.name, v); continue; }
			if (this.refs.has(dest.name)) { fail(`関数@${this.name}の参照型引数${dest.name}は省略できません`); }
			const cell = dest.getCell(vm);
			v ??= def instanceof Const ? def.value : def?.reduce(vm) ?? (cell.type === "number" ? 0n : "");
			if (cell.type === "number" && typeof v === "string") {
				fail(`関数@${this.name}の第${i + 1}引数は数値でなければなりません`);
			}
			cell.set(vm, v, dest.reduceIndex(vm));
		}
	}

	public *run(vm: VM, args: Arg[]): EraGenerator {
		this.enter(vm, args);
		const result = yield* this.thunk.run(vm);
		vm.popContext();
		return result;
	}

	/** 式中関数として実行する */
	public call(vm: VM, args: Arg[]): Leaf {
		this.enter(vm, args);
		if (!this.thunk.sync) { this.runSync(vm); } else { this.last = this.thunk.exec(vm); }
		vm.popContext();
		const r = this.last;
		return r?.type === "return" && r.value.length > 0 ? r.value[0] : this.prop.method === "string" ? "" : 0n;
	}

	private last: ReturnType<Thunk["exec"]> = null;
	private runSync(vm: VM): void {
		const step = this.thunk.run(vm).next();
		if (step.done !== true) { fail(`式中関数@${this.name}の中では入力待ちはできません`); }
		this.last = step.value;
	}
}
