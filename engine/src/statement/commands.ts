import {fail, type Line} from "../error";
import {Binary, type Expr, Form, Variable} from "../expr";
import {colorByName} from "../html";
import type {Cursor} from "../parser/erb";
import ExprParser, {parseArgs, parseForm, parsePrintV} from "../parser/expr";
import {byteLen} from "../strutil";
import Thunk from "../thunk";
import {Cell, type Leaf} from "../value";
import type VM from "../vm";
import * as save from "../save";
import Statement, {type EraGenerator, type Request, type Result} from ".";
import {columnOptions} from "./datatable";
import {Args, methods} from "./methods";

type Factory = (line: Line, arg: string) => Statement;
type Block = (line: Line, arg: string, cur: Cursor) => Statement;
export const commands = new Map<string, Factory>();
export const blocks = new Map<string, Block>();

/** 命令の直後の空白1文字だけを区切りとして除く。残りは表示内容の一部 */
const textArg = (arg: string) => /^[\s　]/.test(arg) ? arg.slice(1) : arg;

export class ErrorStatement extends Statement {
	public constructor(raw: Line, private message: string) { super(raw); }
	public override exec(): Result | null { return fail(this.message); }
	public *run(): EraGenerator { return this.exec(); }
	public override parts(): unknown { return this.exec(); }
}

/** 入力待ちのない命令 */
class Simple<T> extends Statement {
	private parsed?: {value: T};
	public constructor(
		raw: Line, private arg: string, private parse: (s: string) => T,
		private fn: (vm: VM, a: T) => Result | null | void,
	) { super(raw); }
	public override parts(): unknown { return this.parse(this.arg); }
	public override exec(vm: VM): Result | null {
		this.parsed ??= {value: this.parse(this.arg)};
		return this.fn(vm, this.parsed.value) ?? null;
	}
	public *run(vm: VM): EraGenerator { return this.exec(vm); }
}

/** 入力待ちや他の関数の呼び出しをする命令 */
class Waiting<T> extends Statement {
	private parsed?: {value: T};
	public constructor(
		raw: Line, private arg: string, private parse: (s: string) => T,
		private fn: (vm: VM, a: T) => EraGenerator<Result | null | void>,
	) { super(raw); }
	public override parts(): unknown { return this.parse(this.arg); }
	public *run(vm: VM): EraGenerator {
		this.parsed ??= {value: this.parse(this.arg)};
		return (yield* this.fn(vm, this.parsed.value)) ?? null;
	}
}

type Names = string;
const each = (names: Names, f: (n: string) => void) => names.split(" ").forEach(f);
function raw(names: Names, fn: (vm: VM, a: string, name: string) => Result | null | void) {
	each(names, (n) => commands.set(n, (l, a) => new Simple(l, a, (s) => s.trim(), (vm, v) => fn(vm, v, n))));
}
function form(names: Names, fn: (vm: VM, a: string, name: string) => Result | null | void) {
	each(names, (n) => commands.set(n, (l, a) => new Simple(l, a, (s) => parseForm(textArg(s)), (vm, f) => fn(vm, f.reduce(vm), n))));
}
function args(names: Names, fn: (vm: VM, a: Args, name: string) => Result | null | void) {
	each(names, (n) => commands.set(n, (l, a) => new Simple(l, a, parseArgs, (vm, e) => fn(vm, new Args(vm, e, n), n))));
}
function waiting(names: Names, fn: (vm: VM, a: Args, name: string) => EraGenerator<Result | null | void>) {
	each(names, (n) => commands.set(n, (l, a) => new Waiting(l, a, parseArgs, (vm, e) => fn(vm, new Args(vm, e, n), n))));
}

// ---- 代入 ----

export class Assign extends Statement {
	private inner?: (vm: VM) => void;

	private used: unknown[] = [];
	public override parts(vm: VM): unknown { this.compile(vm); return this.used; }

	private compile(vm: VM): (vm: VM) => void {
		const p = new ExprParser(this.raw.text);
		p.ws();
		if (/^(\+\+|--)/.test(p.s.slice(p.i))) {
			const e = p.expr();
			p.end();
			return (v) => { e.reduce(v); };
		}
		const dest = p.variable();
		this.used = [dest];
		p.eat(","); // `VALUE ,= 値` のような左辺の余分なコンマは、本家では無視される
		const op = p.assignOp();
		if (op === null) { return fail(`解釈できない行です: ${this.raw.text}`); }
		const type = dest.getCell(vm).type;
		if (op === "++" || op === "--") {
			const e = new Binary(op[0], dest, {reduce: () => 1n});
			return (v) => dest.assign(v, e.reduce(v));
		}
		if (op === "=" && type === "string" && !vm.config.stringSetExpr) {
			// 右辺は書式付文字列。先頭の空白だけ取り除く
			const f = parseForm(p.rest().replace(/^[\s　]+/, ""));
			this.used.push(f);
			return (v) => dest.assign(v, f.reduce(v));
		}
		if (op === "=" || op === "'=") {
			const list = p.args();
			this.used.push(...list);
			if (list.length === 0) { return fail("代入する値がありません"); }
			if (list.length === 1 && list[0] !== undefined) {
				const e = list[0];
				return (v) => dest.assign(v, e.reduce(v));
			}
			return (v) => assignList(v, dest, list);
		}
		const e = new Binary(op.slice(0, -1), dest, p.expr());
		this.used.push(e);
		p.end();
		return (v) => dest.assign(v, e.reduce(v));
	}

	public override exec(vm: VM): Result | null {
		(this.inner ??= this.compile(vm))(vm);
		return null;
	}
	public *run(vm: VM): EraGenerator { return this.exec(vm); }
}
function assignList(vm: VM, dest: Variable, list: Array<Expr | undefined>) {
	const cell = dest.getCell(vm);
	const index = dest.reduceIndex(vm);
	const need = cell.dims.length + (cell.isChar && index.length > cell.dims.length ? 1 : 0);
	while (index.length < need) { index.push(0); }
	const values = list.map((e) => e?.reduce(vm));
	for (const v of values) {
		if (v !== undefined) { cell.set(vm, v, index); }
		index[index.length - 1] += 1;
	}
}

// ---- 分岐・繰り返し ----

class If extends Statement {
	public blocks: Thunk[];
	private conds: Array<Expr | undefined>;
	public constructor(line: Line, private branches: Array<{line: Line; arg: string | null; body: Thunk}>) {
		super(line);
		this.blocks = branches.map((b) => b.body);
		this.conds = new Array(branches.length);
		if (this.blocks.every((b) => b.sync)) {
			this.exec = (vm, label) => this.pick(vm, label)?.exec(vm, label) ?? null;
		}
	}
	public override parts(): unknown { return this.branches.map((b) => b.arg === null ? null : single(b.arg)); }
	private pick(vm: VM, label?: string): Thunk | null {
		if (label !== undefined) {
			const t = this.blocks.find((b) => b.labelMap.has(label));
			if (t) { return t; }
		}
		for (let i = 0; i < this.branches.length; ++i) {
			const b = this.branches[i];
			if (b.arg === null) { return b.body; }
			let v: Leaf;
			try {
				v = (this.conds[i] ??= single(b.arg)).reduce(vm);
			} catch (e) { throw vm.wrapError(e, b.line); }
			if (typeof v !== "bigint") { fail("条件式が数値ではありません"); }
			if (v !== 0n) { return b.body; }
		}
		return null;
	}
	public *run(vm: VM, label?: string): EraGenerator {
		const t = this.pick(vm, label);
		return t === null ? null : yield* t.run(vm, t.labelMap.has(label ?? "") ? label : undefined);
	}
}
function single(text: string): Expr {
	const p = new ExprParser(text);
	const e = p.expr();
	if (p.eat(",")) { return e; } // 余分な引数は、本家では警告だけで無視される
	p.end();
	return e;
}
blocks.set("IF", (line, arg, cur) => {
	const list: ConstructorParameters<typeof If>[1] = [];
	let head: {line: Line; arg: string | null} = {line, arg};
	for (;;) {
		const [body, end] = cur.block("ELSEIF", "ELSE", "ENDIF");
		list.push({...head, body});
		if (end.name === "ENDIF") { return new If(line, list); }
		head = {line: end.line, arg: end.name === "ELSE" ? null : end.arg};
	}
});
blocks.set("SIF", (line, arg, cur) => {
	const sub = cur.statement();
	return new If(line, [{line, arg, body: new Thunk([sub], [], [])}]);
});

type CaseCond = {from: Expr; to?: Expr; op?: string};
class SelectCase extends Statement {
	public blocks: Thunk[];
	private value?: Expr;
	private conds: Array<CaseCond[] | undefined>;
	public constructor(line: Line, private arg: string, private branches: Array<{line: Line; arg: string | null; body: Thunk}>) {
		super(line);
		this.blocks = branches.map((b) => b.body);
		this.conds = new Array(branches.length);
		if (this.blocks.every((b) => b.sync)) {
			this.exec = (vm, label) => this.pick(vm, label)?.exec(vm, label) ?? null;
		}
	}
	public override parts(): unknown { return [single(this.arg), this.branches.map((b) => b.arg === null ? null : SelectCase.parse(b.arg))]; }
	private static parse(text: string): CaseCond[] {
		const p = new ExprParser(text);
		const out: CaseCond[] = [];
		while (!p.eof()) {
			const m = /^IS[\s　]*(<<|>>|<=|>=|==|!=|&&|\|\||\^\^|!&|!\||[<>=+\-*/%&|^])/i.exec(p.s.slice(p.i));
			if (m) {
				p.i += m[0].length;
				out.push({op: m[1] === "=" ? "==" : m[1], from: p.expr()});
			} else {
				const from = p.expr();
				p.ws();
				if (/^TO(?=[\s　(])/i.test(p.s.slice(p.i))) { p.i += 2; out.push({from, to: p.expr()}); }
				else { out.push({from}); }
			}
			if (!p.eat(",")) { break; }
		}
		p.end();
		return out;
	}
	private pick(vm: VM, label?: string): Thunk | null {
		if (label !== undefined) {
			const t = this.blocks.find((b) => b.labelMap.has(label));
			if (t) { return t; }
		}
		const v = (this.value ??= single(this.arg)).reduce(vm);
		const same = (x: Leaf) => typeof x === typeof v ? x : fail("CASEの値の型がSELECTCASEと一致しません");
		for (let i = 0; i < this.branches.length; ++i) {
			const b = this.branches[i];
			if (b.arg === null) { return b.body; }
			try {
				for (const c of this.conds[i] ??= SelectCase.parse(b.arg)) {
					const from = same(c.from.reduce(vm));
					if (c.op !== undefined) {
						if (new Binary(c.op, {reduce: () => v}, {reduce: () => from}).reduce(vm) !== 0n) { return b.body; }
					} else if (c.to !== undefined) {
						if (from <= v && v <= same(c.to.reduce(vm))) { return b.body; }
					} else if (from === v) { return b.body; }
				}
			} catch (e) { throw vm.wrapError(e, b.line); }
		}
		return null;
	}
	public *run(vm: VM, label?: string): EraGenerator {
		const t = this.pick(vm, label);
		return t === null ? null : yield* t.run(vm, t.labelMap.has(label ?? "") ? label : undefined);
	}
}
blocks.set("SELECTCASE", (line, arg, cur) => {
	const list: ConstructorParameters<typeof SelectCase>[2] = [];
	let [, end] = cur.block("CASE", "CASEELSE", "ENDSELECT");
	while (end.name !== "ENDSELECT") {
		const head = end;
		const [body, next] = cur.block("CASE", "CASEELSE", "ENDSELECT");
		list.push({line: head.line, arg: head.name === "CASEELSE" ? null : head.arg, body});
		end = next;
	}
	return new SelectCase(line, arg, list);
});

type LoopState = {cell?: Cell; index?: number[]; end?: bigint; step?: bigint};
abstract class Loop extends Statement {
	public blocks: Thunk[];
	public constructor(line: Line, protected body: Thunk, private testAfter = false) {
		super(line);
		this.blocks = [body];
		if (body.sync) { this.exec = this.execSync; }
	}
	protected abstract begin(vm: VM, jumped: boolean): LoopState;
	protected abstract test(vm: VM, s: LoopState): boolean;
	protected abstract next(vm: VM, s: LoopState): void;

	/** 戻り値: undefined=続行 */
	private after(vm: VM, s: LoopState, r: Result | null): Result | null | undefined {
		if (r !== null && r.type !== "continue") {
			if (r.type !== "break") { return r; }
			this.next(vm, s); // eramaker互換: BREAKでもカウンタは進む
			return null;
		}
		this.next(vm, s);
		return this.testAfter && !this.test(vm, s) ? null : undefined;
	}
	private execSync(vm: VM, label?: string): Result | null {
		let enter = label !== undefined && this.body.labelMap.has(label) ? label : undefined;
		const s = this.begin(vm, enter !== undefined);
		while (enter !== undefined || this.testAfter || this.test(vm, s)) {
			const r = this.after(vm, s, this.body.exec(vm, enter));
			enter = undefined;
			if (r !== undefined) { return r; }
		}
		return null;
	}
	public *run(vm: VM, label?: string): EraGenerator {
		let enter = label !== undefined && this.body.labelMap.has(label) ? label : undefined;
		const s = this.begin(vm, enter !== undefined);
		while (enter !== undefined || this.testAfter || this.test(vm, s)) {
			const r = this.after(vm, s, yield* this.body.run(vm, enter));
			enter = undefined;
			if (r !== undefined) { return r; }
		}
		return null;
	}
}
class CountLoop extends Loop {
	private parsed?: {v: Variable; start: Expr | undefined; end: Expr; step: Expr | undefined};
	public constructor(line: Line, private arg: string, body: Thunk, private repeat: boolean) { super(line, body); }
	public override parts(): unknown { this.parse(); return this.parsed; }
	private parse(): NonNullable<CountLoop["parsed"]> {
		if (!this.parsed) {
			const p = new ExprParser(this.arg);
			const v = this.repeat ? new Variable("COUNT", []) : p.variable();
			if (!this.repeat) { p.need(","); }
			const a = p.args();
			const end = a[this.repeat ? 0 : 1] ?? fail("繰り返しの終了値がありません");
			this.parsed = {v, start: this.repeat ? undefined : a[0], end, step: this.repeat ? undefined : a[2]};
		}
		return this.parsed;
	}
	protected begin(vm: VM, jumped: boolean): LoopState {
		const {v, start, end, step} = this.parse();
		const cell = v.getCell(vm);
		const index = v.reduceIndex(vm);
		const from = (start?.reduce(vm) ?? 0n) as bigint;
		const s = {cell, index, end: end.reduce(vm) as bigint, step: (step?.reduce(vm) ?? 1n) as bigint};
		if (!jumped) { cell.set(vm, from, index); }
		return s;
	}
	protected test(vm: VM, s: LoopState): boolean {
		const now = s.cell!.get(vm, s.index!) as bigint;
		return s.step! > 0n ? now < s.end! : s.step! < 0n && now > s.end!;
	}
	protected next(vm: VM, s: LoopState): void {
		s.cell!.set(vm, (s.cell!.get(vm, s.index!) as bigint) + s.step!, s.index!);
	}
}
class CondLoop extends Loop {
	private cond?: Expr;
	public constructor(line: Line, private condLine: Line, private arg: string, body: Thunk, after: boolean) { super(line, body, after); }
	public override parts(): unknown { return single(this.arg); }
	protected begin(): LoopState { return {}; }
	protected test(vm: VM): boolean {
		try { return (this.cond ??= single(this.arg)).reduce(vm) !== 0n; } catch (e) { throw vm.wrapError(e, this.condLine); }
	}
	protected next(): void { /* カウンタなし */ }
}
blocks.set("REPEAT", (l, a, cur) => new CountLoop(l, a, cur.block("REND")[0], true));
blocks.set("FOR", (l, a, cur) => new CountLoop(l, a, cur.block("NEXT")[0], false));
blocks.set("WHILE", (l, a, cur) => new CondLoop(l, l, a, cur.block("WEND")[0], false));
blocks.set("DO", (l, _a, cur) => {
	const [body, end] = cur.block("LOOP");
	return new CondLoop(l, end.line, end.arg, body, true);
});
raw("BREAK", () => ({type: "break"}));
raw("CONTINUE", () => ({type: "continue"}));

class NoSkip extends Statement {
	public blocks: Thunk[];
	public constructor(line: Line, private body: Thunk) { super(line); this.blocks = [body]; }
	public *run(vm: VM, label?: string): EraGenerator {
		const old = vm.printer.skip;
		vm.printer.skip = false;
		const r = yield* this.body.run(vm, label);
		vm.printer.skip = old;
		return r;
	}
}
blocks.set("NOSKIP", (l, _a, cur) => new NoSkip(l, cur.block("ENDNOSKIP")[0]));

// ---- 関数呼び出し・ジャンプ ----

type Target = {name: string | Form; arg: Array<Expr | undefined>};
function parseTarget(text: string, isForm: boolean): Target {
	const p = new ExprParser(text);
	p.ws();
	let name: string | Form;
	if (isForm) {
		name = p.form("([,;");
	} else {
		const m = /^[^(\[,;\s　]*/.exec(p.s.slice(p.i))!;
		name = m[0].toUpperCase();
		p.i += m[0].length;
	}
	if (p.eat("[")) { while (p.i < p.s.length && p.s[p.i++] !== "]") { /* サブ名は未使用 */ } }
	const arg = p.eat("(") ? p.args(")") : p.eat(",") ? p.args() : [];
	return {name, arg};
}
const targetName = (vm: VM, t: Target) => typeof t.name === "string" ? t.name : t.name.reduce(vm).trim().toUpperCase();

class CallStatement extends Statement {
	private target?: Target;
	public blocks: Thunk[];
	public constructor(
		line: Line, private arg: string,
		private kind: "CALL" | "JUMP" | "GOTO" | "CALLF", private isForm: boolean, private isTry: boolean,
		private then?: Thunk, private otherwise?: Thunk,
	) {
		super(line);
		this.blocks = then && otherwise ? [then, otherwise] : [];
	}
	public override parts(vm: VM): unknown {
		const t = parseTarget(this.arg, this.isForm);
		if (typeof t.name === "string" && !this.isTry) {
			const ok = this.kind === "GOTO" ? vm.context().fn.thunk.labelMap.has(t.name) : vm.fnMap.has(t.name) || (this.kind === "CALLF" && t.name in methods);
			if (!ok) { fail(this.kind === "GOTO" ? `ラベル$${t.name}が見つかりません` : `関数@${t.name}が見つかりません${vm.why(t.name)}`); }
		}
		return t;
	}
	public *run(vm: VM, label?: string): EraGenerator {
		if (label !== undefined) {
			const t = this.blocks.find((b) => b.labelMap.has(label));
			if (t) { return yield* t.run(vm, label); }
		}
		const target = this.target ??= parseTarget(this.arg, this.isForm);
		const name = targetName(vm, target);
		const r = yield* invoke(vm, this.kind, name, target.arg, this.isTry);
		if (r === false) { return this.otherwise ? yield* this.otherwise.run(vm) : null; }
		if (r !== null) { return r; }
		return this.then ? yield* this.then.run(vm) : null;
	}
}
/** 対象が無ければfalse(TRY系のみ) */
function* invoke(vm: VM, kind: string, name: string, arg: Target["arg"], isTry: boolean): EraGenerator<Result | null | false> {
	if (kind === "GOTO") {
		if (vm.context().fn.thunk.labelMap.has(name)) { return {type: "goto", label: name}; }
		return isTry ? false : fail(`ラベル$${name}が見つかりません`);
	}
	const fn = vm.fnMap.get(name);
	if (fn === undefined) {
		if (isTry) { return false; }
		if (kind === "CALLF" && methods[name]) { vm.callMethod(name, arg); return null; }
		return fail(vm.eventMap.has(name) ? `イベント関数@${name}はCALLできません` : `関数@${name}が見つかりません${vm.why(name)}`);
	}
	const values = fn.evalArgs(vm, arg);
	if (kind === "CALLF") { fn.call(vm, values); return null; }
	const r = yield* vm.callFn(fn, values);
	if (r !== null) { return r; }
	return kind === "JUMP" ? {type: "return", value: []} : null;
}
for (const kind of ["CALL", "JUMP", "GOTO", "CALLF"] as const) {
	for (const isForm of [false, true]) {
		const base = kind === "CALLF" ? (isForm ? "CALLFORMF" : "CALLF") : kind + (isForm ? "FORM" : "");
		commands.set(base, (l, a) => new CallStatement(l, a, kind, isForm, false));
		commands.set("TRY" + base, (l, a) => new CallStatement(l, a, kind, isForm, true));
		if (kind !== "CALLF") {
			blocks.set("TRYC" + base, (l, a, cur) => {
				const [then] = cur.block("CATCH");
				return new CallStatement(l, a, kind, isForm, true, then, cur.block("ENDCATCH")[0]);
			});
		}
	}
	if (kind !== "CALLF") {
		blocks.set(`TRY${kind}LIST`, (line, _a, cur) => {
			const list: Array<{arg: string; target?: Target}> = [];
			for (;;) {
				const [, end] = cur.block("FUNC", "ENDFUNC");
				if (end.name === "ENDFUNC") { break; }
				list.push({arg: end.arg});
			}
			return new Waiting(line, "", () => list, function* (vm, l) {
				for (const item of l) {
					const t = item.target ??= parseTarget(item.arg, true);
					const r = yield* invoke(vm, kind, targetName(vm, t), t.arg, true);
					if (r !== false) { return r; }
				}
				return null;
			});
		});
	}
}
commands.set("CALLEVENT", (l, a) => new Waiting(l, a, (s) => s.trim().toUpperCase(), (vm, n) => vm.callEvent(n)));
args("RETURN", (vm, a) => ({type: "return", value: a.n === 0 ? [0n] : a.exprs.map((e) => e?.reduce(vm) ?? 0n)}));
form("RETURNFORM", (vm, s) => ({type: "return", value: s.trim() === "" ? [0n] : parseArgs(s).map((e) => e?.reduce(vm) ?? 0n)}));
args("RETURNF", (_vm, a) => ({type: "return", value: a.n === 0 ? [] : [a.val(0)]}));
raw("RESTART", () => ({type: "goto", label: ""}));
raw("BEGIN FORCE_BEGIN", (vm, a) => {
	const k = a.toUpperCase();
	if (!/^(SHOP|TRAIN|AFTERTRAIN|ABLUP|TURNEND|FIRST|TITLE)$/.test(k)) { fail(`BEGINのキーワード"${a}"は未定義です`); }
	vm.nextBegin = k;
	vm.printer.resetStyle();
	return {type: "return", value: [0n]};
});
raw("QUIT FORCE_QUIT", () => ({type: "quit"}));
raw("QUIT_AND_RESTART FORCE_QUIT_AND_RESTART", () => ({type: "quit", restart: true}));
form("THROW", (_vm, s) => fail(s === "" ? "THROWが実行されました" : s));

// ---- 表示 ----

for (const single_ of ["", "SINGLE"]) {
	for (const kind of ["", "V", "S", "FORM", "FORMS"]) {
		for (const color of ["", "K", "D"]) {
			for (const tail of single_ ? [""] : ["", "L", "W", "N"]) {
				const parse = (s: string): Expr[] => kind === "" ? [{reduce: () => textArg(s)}] :
					kind === "FORM" ? [parseForm(textArg(s))] :
					kind === "V" ? parsePrintV(s).map((e) => e ?? {reduce: () => ""}) : [single(s)];
				const print = (vm: VM, list: Expr[]) => {
					if (vm.printer.skip) { return; }
					let text = "";
					for (const e of list) { text += String(e.reduce(vm)); }
					if (kind === "FORMS") { text = parseForm(text).reduce(vm); }
					if (single_) { vm.printer.newline(false); }
					vm.printer.print(text, {ignoreColor: color === "D"});
					if (tail === "L" || tail === "W" || single_) { vm.printer.newline(); }
				};
				const name = `PRINT${single_}${kind}${color}${tail}`;
				commands.set(name, tail === "W" || tail === "N" ?
					(l, a) => new Waiting(l, a, parse, function* (vm, list) {
						if (vm.printer.skip) { return; }
						print(vm, list);
						yield* wait(vm, {force: false, anyKey: false});
					}) :
					(l, a) => new Simple(l, a, parse, print));
			}
		}
	}
}
for (const k of ["", "K", "D"]) {
	for (const [suffix, right] of [["C", true], ["LC", false]] as const) {
		commands.set(`PRINT${suffix}${k}`, (l, a) => new Simple(l, a, textArg, (vm, s) => vm.printer.printC(s, right, undefined, k === "D")));
		form(`PRINTFORM${suffix}${k}`, (vm, s) => vm.printer.printC(s, right, undefined, k === "D"));
	}
}
commands.set("PRINTPLAIN", (l, a) => new Simple(l, a, textArg, (vm, s) => vm.printer.print(s, {plain: true})));
form("PRINTPLAINFORM", (vm, s) => vm.printer.print(s, {plain: true}));
args("PRINTBUTTON", (vm, a) => vm.printer.button(a.str(0), String(a.val(1))));
args("PRINTBUTTONC", (vm, a) => vm.printer.printC(a.str(0), true, String(a.val(1))));
args("PRINTBUTTONLC", (vm, a) => vm.printer.printC(a.str(0), false, String(a.val(1))));

/** PRINTDATA系とSTRDATA。DATALIST～ENDLISTは改行でつないだ1項目になる */
function parseData(cur: Cursor): Array<Array<{form: boolean; text: string; parsed?: Form}>> {
	const items: ReturnType<typeof parseData> = [];
	let list: ReturnType<typeof parseData>[number] | null = null;
	for (;;) {
		const [, end] = cur.block("DATA", "DATAFORM", "DATALIST", "ENDLIST", "ENDDATA");
		switch (end.name) {
			case "DATALIST": list = []; break;
			case "ENDLIST": if (list) { items.push(list); } list = null; break;
			case "ENDDATA": return items;
			default: {
				const d = {form: end.name === "DATAFORM", text: textArg(end.arg)};
				if (list) { list.push(d); } else { items.push([d]); }
			}
		}
	}
}
function pickData(vm: VM, items: ReturnType<typeof parseData>, dest?: Variable): string {
	if (items.length === 0) { return ""; }
	const i = vm.random.below(items.length);
	dest?.assign(vm, BigInt(i));
	return items[i].map((d) => d.form ? (d.parsed ??= parseForm(d.text)).reduce(vm) : d.text).join("\n");
}
for (const k of ["", "K", "D"]) {
	for (const tail of ["", "L", "W"]) {
		blocks.set(`PRINTDATA${k}${tail}`, (line, arg, cur) => {
			const items = parseData(cur);
			const dest = arg.trim() === "" ? undefined : new ExprParser(arg).variable();
			const print = (vm: VM) => {
				if (vm.printer.skip) { return; }
				vm.printer.print(pickData(vm, items, dest), {ignoreColor: k === "D"});
				if (tail !== "") { vm.printer.newline(); }
			};
			return tail === "W" ? new Waiting(line, "", () => 0, function* (vm) {
				if (vm.printer.skip) { return; }
				print(vm);
				yield* wait(vm, {force: false, anyKey: false});
			}) : new Simple(line, "", () => 0, print);
		});
	}
}
blocks.set("STRDATA", (line, arg, cur) => {
	const items = parseData(cur);
	const dest = arg.trim() === "" ? new Variable("RESULTS", []) : new ExprParser(arg).variable();
	return new Simple(line, "", () => 0, (vm) => dest.assign(vm, pickData(vm, items)));
});

raw("DRAWLINE", (vm) => vm.printer.rule(vm.config.drawLine));
commands.set("CUSTOMDRAWLINE", (l, a) => new Simple(l, a, textArg, (vm, s) => vm.printer.rule(s)));
form("DRAWLINEFORM", (vm, s) => vm.printer.rule(s));
form("REUSELASTLINE", (vm, s) => vm.printer.temporary(s));
args("CLEARLINE", (vm, a) => { vm.printer.newline(false); vm.printer.clear(a.num(0)); });
args("BAR", (vm, a) => vm.printer.print(vm.bar(a.int(0), a.int(1), a.int(2))));
args("BARL", (vm, a) => { vm.printer.print(vm.bar(a.int(0), a.int(1), a.int(2))); vm.printer.newline(); });
args("SKIPDISP", (vm, a) => { vm.printer.skip = a.int(0) !== 0n; vm.setResult(a.int(0) !== 0n ? 1n : 0n); });
args("REDRAW", (vm, a) => { vm.printer.draw = (a.int(0) & 1n) !== 0n; if (a.int(0) >= 2n) { vm.printer.flush(); } });
raw("ALIGNMENT", (vm, s) => {
	const v = s.toUpperCase();
	vm.printer.align = v === "LEFT" || v === "CENTER" || v === "RIGHT" ? v : fail(`ALIGNMENTのキーワード"${s}"は未定義です`);
});
const hex = (v: bigint) => (v & 0xFFFFFFn).toString(16).padStart(6, "0").toUpperCase();
const color = (a: Args) => a.n >= 3 ? hex((a.int(0) << 16n) | (a.int(1) << 8n) | a.int(2)) : hex(a.int(0));
const named = (s: string) => colorByName(s) ?? fail(`色名"${s}"は未定義です`);
args("SETCOLOR", (vm, a) => vm.printer.setStyle({color: color(a)}));
args("SETBGCOLOR", (vm, a) => vm.printer.setBackground(color(a)));
raw("SETCOLORBYNAME", (vm, s) => vm.printer.setStyle({color: named(s)}));
raw("SETBGCOLORBYNAME", (vm, s) => vm.printer.setBackground(named(s)));
raw("RESETCOLOR", (vm) => vm.printer.setStyle({color: vm.printer.base.color}));
raw("RESETBGCOLOR", (vm) => vm.printer.setBackground(vm.printer.baseBackground));
raw("FONTBOLD", (vm) => vm.printer.setStyle({bold: true}));
raw("FONTITALIC", (vm) => vm.printer.setStyle({italic: true}));
raw("FONTREGULAR", (vm) => vm.printer.setStyle({bold: false, italic: false, strike: false, underline: false}));
args("FONTSTYLE", (vm, a) => {
	const v = a.int(0, 0n);
	vm.printer.setStyle({bold: (v & 1n) !== 0n, italic: (v & 2n) !== 0n, strike: (v & 4n) !== 0n, underline: (v & 8n) !== 0n});
});
args("SETFONT", (vm, a) => vm.printer.setStyle({font: a.str(0, "")}));
commands.set("HTML_PRINT", (l, arg) => new Simple(l, arg, parsePrintV, (vm, e) => {
	const a = new Args(vm, e, "HTML_PRINT");
	vm.printer.html(a.str(0), a.int(1, 0n) !== 0n);
}));
args("HTML_PRINT_ISLAND", (vm, a) => vm.printer.island(a.str(0)));
raw("HTML_PRINT_ISLAND_CLEAR", (vm) => vm.printer.island(null));
args("HTML_TAGSPLIT", (vm, a) => {
	const parts = a.str(0).match(/<[^>]*>|[^<]+/g) ?? [];
	parts.forEach((p, i) => a.has(2) ? a.arr(2).set(i, p) : vm.set("RESULTS", p, i));
	if (a.has(1)) { a.v(1).assign(vm, BigInt(parts.length)); } else { vm.setResult(BigInt(parts.length)); }
});
args("DT_COLUMN_OPTIONS", columnOptions);
args("PRINT_IMG", (vm, a) => vm.printer.piece({text: "", img: {src: a.str(0)}}));
args("PRINT_RECT", (vm, a) => vm.printer.piece({text: "", shape: a.n >= 4 ?
	{type: "rect", x: a.num(0), y: a.num(1), width: a.num(2), height: a.num(3)} :
	{type: "rect", x: 0, y: 0, width: a.num(0), height: 100}}));
args("PRINT_SPACE", (vm, a) => vm.printer.piece({text: "", shape: {type: "space", x: 0, y: 0, width: a.num(0), height: 100}}));
form("DEBUGPRINT DEBUGPRINTL DEBUGPRINTFORM DEBUGPRINTFORML", (vm, s) => vm.printer.push({type: "debug", value: s}));

const list = (vm: VM, no: number, name: string, f: (n: string, v: Leaf) => string) => {
	const c = vm.chara(no, name).cell(vm.globalMap.get(name)!);
	let out = "";
	for (let i = 0; i < c.size; ++i) {
		const label = vm.csvName(name, i);
		if (label !== "" && c.at(i) !== 0n) { out += f(label, c.at(i)); }
	}
	return out;
};
args("PRINT_ABL PRINT_MARK PRINT_TALENT PRINT_EXP", (vm, a, n) => {
	const key = n.slice(6);
	vm.printer.print(list(vm, a.num(0), key, (l, v) => key === "TALENT" ? `[${l}]` : key === "EXP" ? `${l}${v} ` : `${l}LV${v} `));
	vm.printer.newline();
});
args("PRINT_PALAM", (vm, a) => {
	const c = vm.chara(a.num(0), "PALAM").cell(vm.globalMap.get("PALAM")!);
	let count = 0;
	for (let i = 0; i < Math.min(100, c.size); ++i) {
		const label = vm.csvName("PALAM", i);
		if (label === "") { continue; }
		const v = c.at(i) as bigint;
		const lv = Number(vm.level("PALAMLV", v, 4n));
		const from = vm.int("PALAMLV", lv);
		const to = vm.int("PALAMLV", lv + 1);
		const ch = "-=>*"[Math.min(lv, 3)] ?? "*";
		const filled = v >= to ? 10 : Number((v - from) * 10n / (to - from || 1n));
		vm.printer.printC(`${label}[${ch.repeat(filled)}${".".repeat(10 - filled)}]${String(v).padStart(6)}`, true);
		if (++count % vm.config.printCPerLine === 0) { vm.printer.newline(false); }
	}
	vm.printer.newline(false);
});
raw("PRINT_ITEM", (vm) => {
	const items: string[] = [];
	for (let i = 0; i < vm.globalMap.get("ITEM")!.size; ++i) {
		const n = vm.int("ITEM", i);
		if (n !== 0n) { items.push(`${vm.csvName("ITEM", i)}(${n}) `); }
	}
	vm.printer.printLine("所持アイテム：" + (items.length > 0 ? items.join("") : "なし"));
});
raw("PRINT_SHOPITEM", (vm) => {
	let count = 0;
	for (let i = 0; i < vm.globalMap.get("ITEMSALES")!.size; ++i) {
		if (!vm.onSale(i)) { continue; }
		vm.printer.printC(`[${i}] ${vm.csvName("ITEM", i)}(${vm.money(String(vm.int("ITEMPRICE", i)))})`, false);
		if (++count % vm.config.printCPerLine === 0) { vm.printer.newline(false); }
	}
	vm.printer.newline(false);
});
const upcheck = (vm: VM, no: number, up: Cell, down: Cell) => {
	const palam = vm.chara(no, "PALAM").cell(vm.globalMap.get("PALAM")!);
	for (let i = 0; i < Math.min(palam.size, up.size, down.size); ++i) {
		const u = up.at(i) as bigint;
		const d = down.at(i) as bigint;
		if (u <= 0n && d <= 0n) { continue; }
		const old = palam.at(i) as bigint;
		palam.put(i, old + u - d);
		vm.printer.printLine(`${vm.csvName("PALAM", i)} ${old}${u > 0n ? `+${u}` : ""}${d > 0n ? `-${d}` : ""}=${old + u - d}`);
	}
	up.clear();
	down.clear();
};
raw("UPCHECK", (vm) => {
	const t = Number(vm.int("TARGET"));
	if (t >= 0 && t < vm.characterList.length) { upcheck(vm, t, vm.globalMap.get("UP")!, vm.globalMap.get("DOWN")!); }
});
args("CUPCHECK", (vm, a) => {
	const c = vm.chara(a.num(0), "CUP");
	upcheck(vm, a.num(0), c.cell(vm.globalMap.get("CUP")!), c.cell(vm.globalMap.get("CDOWN")!));
});

// ---- 入力 ----

function* wait(vm: VM, o: {force: boolean; anyKey: boolean; timeout?: number}): EraGenerator<void> {
	if (!vm.printer.skip) { yield* vm.printer.request({type: "wait", ...o}); }
}
waiting("WAIT", (vm) => wait(vm, {force: false, anyKey: false}));
waiting("WAITANYKEY", (vm) => wait(vm, {force: false, anyKey: true}));
waiting("FORCEWAIT", (vm) => wait(vm, {force: true, anyKey: false}));
waiting("TWAIT", (vm, a) => wait(vm, {force: a.int(1, 0n) !== 0n, anyKey: false, timeout: a.num(0)}));
waiting("AWAIT", (vm, a) => {
	vm.printer.flush();
	return wait(vm, {force: true, anyKey: false, timeout: Math.max(1, Math.min(10000, a.num(0, 0)))});
});

type InputOption = {mode: "int" | "str" | "any"; one: boolean; def?: Leaf; mouse?: boolean; timeout?: number; showTime?: boolean; message?: string; source?: object};
export function* input(vm: VM, o: InputOption): EraGenerator<Leaf> {
	const p = vm.printer;
	if (p.skip) {
		if (o.def === undefined) { fail("SKIPDISP中にデフォルト値のない入力命令は使えません"); }
		return o.def;
	}
	const req: Request = {
		type: "input", mode: o.mode, one: o.one, hasDefault: o.def !== undefined,
		mouse: o.mouse ?? false, timeout: o.timeout, showTime: o.showTime,
		keep: o.source === undefined || (vm.lastInput.source === o.source && vm.lastInput.mode === o.mode),
	};
	vm.lastInput = {source: o.source, mode: o.mode};
	for (;;) {
		const reply = yield* p.request(req);
		vm.isTimeout = reply === null;
		if (reply === null) {
			if (o.message !== "") { p.printLine(o.message ?? vm.config.timeup); }
			return o.def ?? (o.mode === "int" ? 0n : "");
		}
		let text = reply.text;
		if (o.mouse) { vm.setResult(BigInt(reply.clicked ?? 0), 1); }
		if (text === "" && o.def !== undefined) { p.printLine(String(o.def)); return o.def; }
		if (o.one && text !== "") { text = [...text][0]; }
		if (o.mode === "int") {
			if (!/^\s*[+-]?\d+\s*$/.test(text)) {
				if (o.mouse && reply.clicked) { return 0n; }
				continue; // 数値以外は無視して待ち続ける
			}
			const v = BigInt.asIntN(64, BigInt(text.trim().replace(/^\+/, "")));
			p.printLine(String(v));
			return v;
		}
		p.print(text);
		p.newline(false);
		return o.mode === "any" && /^[+-]?\d+$/.test(text) ? BigInt(text.replace(/^\+/, "")) : text;
	}
}
const store = (vm: VM, v: Leaf) => { if (typeof v === "bigint") { vm.setResult(v); } else { vm.set("RESULTS", v); } };
for (const one of [false, true]) {
	const n = one ? "ONE" : "";
	waiting(`${n}INPUT ${n}BINPUT`, function* (vm, a) {
		store(vm, yield* input(vm, {mode: "int", one, def: a.has(0) ? a.int(0) : undefined, mouse: a.int(1, 0n) !== 0n, source: a.exprs}));
	});
	each(`${n}INPUTS ${n}BINPUTS`, (name) => commands.set(name, (l, arg) => new Waiting(l, arg, (s) => {
		// 既定値は書式付文字列。EM拡張の第2引数(マウス入力)は数値の時だけ認識する
		const m = /^(.*?),\s*(\d+)\s*$/.exec(textArg(s));
		const text = m ? m[1] : textArg(s);
		return {def: text === "" ? undefined : parseForm(text), mouse: m !== null && m[2] !== "0"};
	}, function* (vm, o) {
		store(vm, yield* input(vm, {mode: "str", one, def: o.def?.reduce(vm), mouse: o.mouse, source: o}));
	})));
	for (const s of [false, true]) {
		waiting(`T${n}INPUT${s ? "S" : ""}`, function* (vm, a) {
			store(vm, yield* input(vm, {
				mode: s ? "str" : "int", one, timeout: a.num(0), def: s ? a.str(1) : a.int(1),
				showTime: a.int(2, 1n) !== 0n, message: a.has(3) ? a.str(3) : undefined, mouse: a.int(4, 0n) !== 0n, source: a.exprs,
			}));
		});
	}
}
waiting("INPUTANY", function* (vm, a) { store(vm, yield* input(vm, {mode: "any", one: false, source: a.exprs})); });
waiting("INPUTMOUSEKEY", function* (vm, a) {
	const r = yield* vm.printer.request({
		type: "input", mode: "any", one: false, hasDefault: true, mouse: true,
		timeout: a.num(0, 0) > 0 ? a.num(0) : undefined,
	});
	// RESULT:0 = 1:マウス 3:キー 4:時間切れ
	const values = r === null ? [4n] : r.clicked ? [1n, r.clicked === 2 ? 0x200000n : 0x100000n] : [3n, 13n];
	for (let i = 0; i < 6; ++i) { vm.setResult(values[i] ?? 0n, i); }
	if (r !== null && /^-?\d+$/.test(r.text)) { vm.setResult(BigInt(r.text), 5); }
});

// ---- 変数・文字列 ----

args("VARSET", (vm, a) => {
	const v = a.v(0);
	const cell = v.getCell(vm);
	const value = a.has(1) ? a.val(1) : cell.type === "number" ? 0n : "";
	if (cell.isConst) { fail(`定数${cell.name}には代入できません`); }
	const index = v.reduceIndex(vm);
	const target = cell.isChar ? vm.chara(index[0] ?? Number(vm.int("TARGET")), cell.name).cell(cell) : cell;
	if (cell.dims.length === 1 && a.n > 2) { target.fill(value, a.num(2, 0), a.num(3, cell.size)); } else { target.fill(value); }
});
args("CVARSET", (vm, a) => {
	const v = a.v(0);
	const cell = v.getCell(vm);
	if (!cell.isChar) { fail("CVARSETにはキャラクタ変数が必要です"); }
	let i = 0;
	if (a.has(1)) {
		const e = a.exprs[1]!;
		const probe = new Variable(v.raw, [{reduce: () => 0n}, e]);
		i = probe.reduceIndex(vm)[1];
	}
	const value = a.has(2) ? a.val(2) : cell.type === "number" ? 0n : "";
	for (let c = a.num(3, 0); c < a.num(4, vm.characterList.length); ++c) { cell.set(vm, value, cell.dims.length === 0 ? [c] : [c, i]); }
});
args("SWAP", (vm, a) => {
	const [x, y] = [a.v(0), a.v(1)];
	const [cx, ix, cy, iy] = [x.getCell(vm), x.reduceIndex(vm), y.getCell(vm), y.reduceIndex(vm)];
	const t = cx.get(vm, ix);
	cx.set(vm, cy.get(vm, iy), ix);
	cy.set(vm, t, iy);
});
commands.set("TIMES", (l, arg) => new Simple(l, arg, (s) => {
	const p = new ExprParser(s);
	const v = p.variable();
	p.need(",");
	const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?/.exec(p.rest())!;
	const frac = m[3] ?? "";
	const num = BigInt((m[2] || "0") + frac) * (m[1] === "-" ? -1n : 1n);
	return {v, num, den: 10n ** BigInt(frac.length)};
}, (vm, {v, num, den}) => v.assign(vm, (v.reduce(vm) as bigint) * num / den)));
for (const [name, f] of [
	["SETBIT", (v: bigint, b: bigint) => v | (1n << b)], ["CLEARBIT", (v: bigint, b: bigint) => v & ~(1n << b)],
	["INVERTBIT", (v: bigint, b: bigint) => v ^ (1n << b)],
] as Array<[string, (v: bigint, b: bigint) => bigint]>) {
	args(name, (vm, a) => {
		let v = a.v(0).reduce(vm) as bigint;
		for (let i = 1; i < a.n; ++i) {
			const b = a.int(i);
			if (b < 0n || b > 63n) { fail(`${name}のビット番号(${b})が範囲外です`); }
			v = f(v, b);
		}
		a.v(0).assign(vm, v);
	});
}
args("ARRAYSHIFT", (vm, a) => {
	const arr = a.arr(0);
	const shift = a.num(1);
	const start = a.num(3, 0);
	const end = Math.min(arr.length, start + a.num(4, arr.length - start));
	const old: Leaf[] = [];
	for (let i = start; i < end; ++i) { old.push(arr.get(i)); }
	for (let i = start; i < end; ++i) { arr.set(i, old[i - start - shift] ?? a.val(2)); }
});
args("ARRAYREMOVE", (vm, a) => {
	const arr = a.arr(0);
	const start = a.num(1);
	const count = a.num(2) <= 0 ? arr.length - start : a.num(2);
	const empty = arr.type === "number" ? 0n : "";
	for (let i = start; i < arr.length; ++i) { arr.set(i, i + count < arr.length ? arr.get(i + count) : empty); }
});
args("ARRAYSORT", (vm, a) => {
	const arr = a.arr(0);
	const back = a.keyword(1) === "BACK";
	const start = a.num(2, 0);
	const end = Math.min(arr.length, start + a.num(3, arr.length - start));
	const old: Leaf[] = [];
	for (let i = start; i < end; ++i) { old.push(arr.get(i)); }
	old.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0) * (back ? -1 : 1));
	old.forEach((v, i) => arr.set(start + i, v));
});
args("ARRAYCOPY", (vm, a) => {
	const from = vm.resolve(a.str(0).toUpperCase())[0];
	const to = vm.resolve(a.str(1).toUpperCase())[0];
	if (from.isChar || to.isChar || from.type !== to.type || from.dims.length !== to.dims.length) { fail("ARRAYCOPYの配列の型か次元が一致しません"); }
	const walk = (d: number, index: number[]) => {
		if (d === from.dims.length) { to.set(vm, from.get(vm, index), index); return; }
		for (let i = 0; i < Math.min(from.dims[d], to.dims[d]); ++i) { walk(d + 1, [...index, i]); }
	};
	walk(0, []);
});
args("SPLIT", (vm, a) => {
	const parts = a.str(1) === "" ? [a.str(0)] : a.str(0).split(a.str(1));
	const arr = a.arr(2);
	if (a.has(3)) { a.v(3).assign(vm, BigInt(parts.length)); } else { vm.setResult(BigInt(parts.length)); }
	for (let i = 0; i < Math.min(parts.length, arr.length); ++i) { arr.set(i, parts[i]); }
});
commands.set("STRLEN", (l, a) => new Simple(l, a, textArg, (vm, s) => vm.setResult(BigInt(byteLen(s)))));
commands.set("STRLENU", (l, a) => new Simple(l, a, textArg, (vm, s) => vm.setResult(BigInt(s.length))));
form("STRLENFORM", (vm, s) => vm.setResult(BigInt(byteLen(s))));
form("STRLENFORMU", (vm, s) => vm.setResult(BigInt(s.length)));
form("ENCODETOUNI", (vm, s) => {
	vm.setResult(BigInt(s.length));
	for (let i = 0; i < s.length; ++i) { vm.setResult(BigInt(s.codePointAt(i)!), i + 1); }
});
form("PUTFORM", (vm, s) => vm.set("SAVEDATA_TEXT", vm.str("SAVEDATA_TEXT") + s));
args("VARSIZE", (vm, a) => a.v(0).getCell(vm).dims.forEach((d, i) => vm.setResult(BigInt(d), i)));
for (const [name, type] of [["VARI", "number"], ["VARS", "string"]] as const) {
	commands.set(name, (l, arg) => new Simple(l, arg, (s) => {
		const p = new ExprParser(s);
		const id = (p.ident() ?? fail("変数名がありません")).toUpperCase();
		const size = p.eat(",") ? p.expr() : undefined;
		return {id, size, init: p.eat("=") ? p.args() : []};
	}, (vm, d) => {
		const values = d.init.map((e) => e?.reduce(vm) ?? (type === "number" ? 0n : ""));
		const size = d.size ? Number(d.size.reduce(vm)) : Math.max(1, values.length);
		vm.context().dynamic.set(d.id, new Cell(type, d.id, [size]).loadList(values));
	}));
}

// ---- キャラクタ ----

args("ADDCHARA ADDSPCHARA", (vm, a) => { for (let i = 0; i < a.n; ++i) { vm.addChara(a.num(i)); } });
raw("ADDDEFCHARA", (vm) => vm.addDefaultChara());
raw("ADDVOIDCHARA", (vm) => { vm.characterList.push(vm.newChara()); });
args("DELCHARA", (vm, a) => {
	const list = new Set(a.exprs.map((_, i) => { vm.chara(a.num(i), "DELCHARA"); return a.num(i); }));
	vm.characterList = vm.characterList.filter((_, i) => !list.has(i));
});
raw("DELALLCHARA", (vm) => { vm.characterList = []; });
args("SWAPCHARA", (vm, a) => {
	const [x, y] = [a.num(0), a.num(1)];
	const [cx, cy] = [vm.chara(x, "SWAPCHARA"), vm.chara(y, "SWAPCHARA")];
	vm.characterList[x] = cy;
	vm.characterList[y] = cx;
});
args("COPYCHARA", (vm, a) => vm.chara(a.num(1), "COPYCHARA").copyFrom(vm.chara(a.num(0), "COPYCHARA")));
args("ADDCOPYCHARA", (vm, a) => {
	for (let i = 0; i < a.n; ++i) {
		const c = vm.newChara();
		c.copyFrom(vm.chara(a.num(i), "ADDCOPYCHARA"));
		vm.characterList.push(c);
	}
});
/** 並べ替え後もTARGETなどが同じ人物を指すようにする */
const reorder = (vm: VM, next: VM["characterList"]) => {
	const old = vm.characterList;
	for (const name of ["TARGET", "ASSI", "MASTER"]) {
		const c = old[Number(vm.int(name))];
		if (c !== undefined) { vm.set(name, BigInt(next.indexOf(c))); }
	}
	vm.characterList = next;
};
args("PICKUPCHARA", (vm, a) => {
	const next = a.exprs.map((_, i) => a.num(i)).filter((n, i, all) => n >= 0 && all.indexOf(n) === i)
		.map((n) => vm.chara(n, "PICKUPCHARA"));
	reorder(vm, next);
});
args("SORTCHARA", (vm, a) => {
	let key = a.exprs[0] as Variable | undefined;
	let order = a.keyword(1);
	if (key?.name === "FORWARD" || key?.name === "BACK") { order = key.name; key = undefined; }
	const v = key ?? new Variable("NO", []);
	const cell = v.getCell(vm);
	if (!cell.isChar) { fail("SORTCHARAのキーにはキャラクタ変数が必要です"); }
	const index = v.reduceIndex(vm);
	const elem = cell.dims.length === 0 ? [] : index.slice(-cell.dims.length);
	const master = Number(vm.int("MASTER"));
	const fixed = vm.characterList[master] as VM["characterList"][number] | undefined;
	const keyed = vm.characterList.map((c, i) => ({c, k: cell.get(vm, [i, ...elem])})).filter((x) => x.c !== fixed);
	keyed.sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0) * (order === "BACK" ? -1 : 1));
	const next = keyed.map((x) => x.c);
	if (fixed) { next.splice(master, 0, fixed); }
	reorder(vm, next);
});
args("RESET_STAIN", (vm, a) => vm.resetStain(vm.chara(a.num(0), "STAIN")));

// ---- セーブ・システム ----

waiting("SAVEGAME", (vm) => save.saveScreen(vm));
waiting("LOADGAME", (vm) => save.loadScreen(vm, false));
args("SAVEDATA", (vm, a) => save.saveGame(vm, a.num(0), a.str(1)));
args("LOADDATA", (vm, a) => { save.loadGame(vm, a.num(0)); return {type: "begin", keyword: "DATALOADED"}; });
args("DELDATA", (vm, a) => vm.external.setFile(save.gameFile(a.num(0)), null));
raw("SAVEGLOBAL", (vm) => { save.saveGlobal(vm); });
raw("LOADGLOBAL", (vm) => vm.setResult(save.loadGlobal(vm) ? 1n : 0n));
raw("RESETDATA", (vm) => vm.resetData());
raw("RESETGLOBAL", (vm) => vm.resetGlobal());
args("SAVECHARA", (vm, a) => save.saveChara(vm, a.str(0), a.str(1), a.exprs.slice(2).map((_, i) => a.num(i + 2))));
args("LOADCHARA", (vm, a) => vm.setResult(save.loadChara(vm, a.str(0)) ? 1n : 0n));
args("SAVEVAR", (vm, a) => save.saveVar(vm, a.str(0), a.str(1), a.exprs.slice(2).map((_, i) => a.v(i + 2).name)));
args("LOADVAR", (vm, a) => vm.setResult(save.loadVar(vm, a.str(0)) ? 1n : 0n));
args("CALLTRAIN", (vm, a) => {
	vm.trainQueue = [];
	for (let i = 1; i <= a.num(0); ++i) { vm.trainQueue.push(vm.int("SELECTCOM", i)); }
	vm.trainCount = 0;
	return {type: "begin", keyword: "TRAIN_CONTINUE"};
});
raw("STOPCALLTRAIN", (vm) => { vm.trainQueue = null; vm.printer.skip = false; });
args("DOTRAIN", (vm, a) => { vm.set("SELECTCOM", a.int(0)); return {type: "begin", keyword: "TRAIN_DO"}; });
raw("RANDOMIZE", (vm, s) => { vm.random.state = s === "" ? 0 : Number(BigInt.asUintN(32, single(s).reduce(vm) as bigint)); });
raw("DUMPRAND", (vm) => vm.set("RANDDATA", BigInt(vm.random.state >>> 0)));
raw("INITRAND", (vm) => { vm.random.state = Number(vm.int("RANDDATA")); });
args("ASSERT", (_vm, a) => { if (a.int(0) === 0n) { fail("ASSERTに失敗しました"); } });
args("PLAYBGM", (vm, a) => vm.printer.push({type: "sound", action: "bgm", value: a.str(0)}));
args("PLAYSOUND", (vm, a) => vm.printer.push({type: "sound", action: "se", value: a.str(0)}));
raw("STOPBGM", (vm) => vm.printer.push({type: "sound", action: "stopbgm", value: ""}));
raw("STOPSOUND", (vm) => vm.printer.push({type: "sound", action: "stopse", value: ""}));
args("SETBGMVOLUME", (vm, a) => vm.printer.push({type: "sound", action: "bgmvolume", value: String(a.int(0))}));
args("SETSOUNDVOLUME", (vm, a) => vm.printer.push({type: "sound", action: "sevolume", value: String(a.int(0))}));

// 表示補助やデバッグなど、無視しても進行に影響しない命令
raw("CLEARTEXTBOX DEBUGCLEAR OUTPUTLOG TOOLTIP_SETCOLOR TOOLTIP_SETDELAY TOOLTIP_SETDURATION TOOLTIP_SETFONT TOOLTIP_SETFONTSIZE TOOLTIP_CUSTOM TOOLTIP_FORMAT TOOLTIP_IMG CBGCLEAR CBGCLEARBUTTON CBGREMOVEBMAP CBGREMOVERANGE SETBGIMAGE REMOVEBGIMAGE CLEARBGIMAGE BREAKBUTTON SKIPLOG FORCEKANA", () => undefined);
// Windows専用で対応しない命令
raw("UPDATECHECK CALLSHARP REF REFBYNAME", (vm, _a, n) => { vm.warnOnce(`${n}はWindows版専用、または未対応の命令です(無視しました)`); vm.setResult(0n); });

// 式中関数は命令としても使える(結果はRESULT/RESULTSへ入る)
for (const [name, m] of Object.entries(methods)) {
	if (!commands.has(name) && !blocks.has(name)) {
		commands.set(name, (l, a) => new Simple(l, a, (s) => {
			const p = new ExprParser(s);
			return p.eat("(") && s.trim().endsWith(")") ? tryParen(s) : parseArgs(s);
		}, (vm, e) => store(vm, m(vm, new Args(vm, e, name)))));
	}
}
function tryParen(s: string): Array<Expr | undefined> {
	const p = new ExprParser(s);
	p.eat("(");
	const a = p.args(")");
	return p.eof() ? a : parseArgs(s);
}
