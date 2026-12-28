import type {Config} from "./config";
import {type Csv, INDEX_SOURCE, type Template} from "./csv";
import EraJSError, {fail, type Line} from "./error";
import {type Expr, Variable} from "./expr";
import type Fn from "./fn";
import type {Arg} from "./fn";
import ExprParser, {macros} from "./parser/expr";
import Printer from "./printer";
import {buildDim, type Dim} from "./property";
import PRNG from "./random";
import {runScenes} from "./scene";
import type {EraGenerator, Output, Reply, Request, Result} from "./statement";
import type {DataTable} from "./statement/datatable";
import {Graphics, type Size, type Sprite} from "./statement/graphics";
import {type Args, methods} from "./statement/methods";
import {byteLen} from "./strutil";
import {CalcCell, Cell, Character, type Leaf} from "./value";

export type External = {
	/** セーブデータの読み書き。同期で返すこと(永続化は呼び出し側で行う) */
	getFile(name: string): string | null | undefined;
	setFile(name: string, data: string | null): void;
	listFiles?(): Iterable<string>;
	getTime(): number;
	emit(out: Output[]): void;
	/** resourcesのCSVで定義されたスプライト。名前は大文字 */
	sprites?: Iterable<[string, Sprite]>;
	/** ゲームのフォルダからの相対パス(大文字)にある画像の大きさ */
	imageSize?(path: string): Size | undefined;
	exists?(path: string): boolean;
	gameText?(path: string): string | undefined;
};
/** ゲームの実行。入力待ちのたびに要求を返す */
export type Session = Generator<Request, {restart: boolean}, Reply>;
type Context = {fn: Fn; dynamic: Map<string, Cell>};
export type Code = {csv: Csv; config: Config; fnList: Fn[]; headerDims: Dim[]; unusable: Map<string, string>};

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const INT_1D = ("DAY MONEY ITEM TFLAG UP PALAMLV EXPLV EJAC DOWN RESULT COUNT TARGET ASSI MASTER NOITEM LOSEBASE SELECTCOM " +
	"ASSIPLAY PREVCOM TIME ITEMSALES PLAYER NEXTCOM PBAND BOUGHT GLOBAL").split(" ");
const CHARA_INT: Record<string, number> = {
	BASE: 100, MAXBASE: 100, ABL: 100, TALENT: 1000, EXP: 100, MARK: 100, PALAM: 200, SOURCE: 1000, EX: 100, CFLAG: 1000,
	JUEL: 200, RELATION: 1000, EQUIP: 100, TEQUIP: 100, STAIN: 1000, GOTJUEL: 200, NOWEX: 1000, DOWNBASE: 1000,
	CUP: 1000, CDOWN: 1000, TCVAR: 100,
};
/** 名前配列 -> CSVファイル */
const NAME_VARS: Record<string, [string, number]> = {
	ABLNAME: ["ABL", 100], EXPNAME: ["EXP", 100], TALENTNAME: ["TALENT", 1000], PALAMNAME: ["PALAM", 200],
	TRAINNAME: ["TRAIN", 1000], MARKNAME: ["MARK", 100], ITEMNAME: ["ITEM", 1000], BASENAME: ["BASE", 100],
	SOURCENAME: ["SOURCE", 1000], EXNAME: ["EX", 100], EQUIPNAME: ["EQUIP", 100], TEQUIPNAME: ["TEQUIP", 100],
	FLAGNAME: ["FLAG", 10000], TFLAGNAME: ["TFLAG", 1000], CFLAGNAME: ["CFLAG", 1000], TCVARNAME: ["TCVAR", 100],
	CSTRNAME: ["CSTR", 100], STAINNAME: ["STAIN", 1000], CDFLAGNAME1: ["CDFLAG1", 1], CDFLAGNAME2: ["CDFLAG2", 1],
	STRNAME: ["STRNAME", 20000], TSTRNAME: ["TSTR", 100], SAVESTRNAME: ["SAVESTR", 100],
	GLOBALNAME: ["GLOBAL", 1000], GLOBALSNAME: ["GLOBALS", 100], DAYNAME: ["DAY", 100], TIMENAME: ["TIME", 100],
	MONEYNAME: ["MONEY", 100],
};
const EVENTS = new Set(["EVENTFIRST", "EVENTTRAIN", "EVENTSHOP", "EVENTBUY", "EVENTCOM", "EVENTTURNEND", "EVENTCOMEND", "EVENTEND", "EVENTLOAD"]);

export default class VM {
	public random = new PRNG();
	public config: Config;
	public headerDims: Dim[];
	public fnMap = new Map<string, Fn>();
	public eventMap = new Map<string, Fn[]>();
	public globalMap = new Map<string, Cell>();
	public characterList: Character[] = [];
	public maps = new Map<string, Map<string, string>>();
	public tables = new Map<string, DataTable>();
	public external!: External;
	public graphics!: Graphics;
	public printer!: Printer;

	public nextBegin: string | null = null;
	public trainQueue: bigint[] | null = null;
	public trainCount = 0;
	public isTimeout = false;
	/** 直前の入力命令。同じ命令に戻った時は選択肢を有効なままにする */
	public lastInput: {source?: object; mode?: string} = {};
	public lastLoad = {version: -1, no: -1, text: ""};
	private windowTitle: string;
	private stack: Context[] = [];
	private warned = new Set<string>();

	public constructor(public code: Code) {
		this.config = code.config;
		this.headerDims = code.headerDims;
		const gb = code.csv.gamebase;
		this.windowTitle = gb.windowTitle || `${gb.title} ${gb.versionName}`.trim();
		for (const fn of code.fnList) {
			if (EVENTS.has(fn.name)) {
				const list = this.eventMap.get(fn.name) ?? [];
				list.push(fn);
				this.eventMap.set(fn.name, list);
			} else if (!this.fnMap.has(fn.name)) {
				this.fnMap.set(fn.name, fn);
			}
		}
	}

	// ---- 変数 ----

	private define(): void {
		const {csv} = this.code;
		const size = csv.varSize;
		const one = (type: "number" | "string", name: string, def: number, isChar = false) => {
			const n = size.get(name)?.[0] ?? def;
			this.globalMap.set(name, new Cell(type, name, [n > 0 ? n : def], isChar));
		};
		for (const n of [...INT_1D, ...LETTERS]) { one("number", n, 1000); }
		one("number", "FLAG", 10000);
		one("number", "ITEMPRICE", 1000);
		one("number", "RANDDATA", 625);
		for (const n of ["SAVESTR", "RESULTS", "TSTR", "GLOBALS"]) { one("string", n, 100); }
		one("string", "STR", 20000);
		for (const [n, d] of Object.entries(CHARA_INT)) { one("number", n, d, true); }
		one("string", "CSTR", 100, true);
		for (const n of ["NO", "ISASSI"]) { this.globalMap.set(n, new Cell("number", n, [], true)); }
		for (const n of ["NAME", "CALLNAME", "NICKNAME", "MASTERNAME"]) { this.globalMap.set(n, new Cell("string", n, [], true)); }
		const multi = (n: string, def: number[], isChar = false) => {
			const s = size.get(n);
			this.globalMap.set(n, new Cell("number", n, def.map((d, i) => s?.[i] !== undefined && s[i] > 0 ? s[i] : d), isChar));
		};
		multi("CDFLAG", [1, 1], true);
		for (const n of ["DITEMTYPE", "DA", "DB", "DC", "DD", "DE"]) { multi(n, [100, 100]); }
		for (const n of ["TA", "TB"]) { multi(n, [100, 100, 100]); }
		for (const [n, [file, def]] of Object.entries(NAME_VARS)) {
			const names = csv.names.get(file)!;
			const related = Math.max(size.get(n)?.[0] ?? 0, size.get(file)?.[0] ?? 0) || def;
			const cell = new Cell("string", n, [Math.max(related, ...[...names.keys()].map((k) => k + 1))]).load(names);
			cell.isConst = true;
			this.globalMap.set(n, cell);
		}

		const calc = (n: string, get: (vm: VM, i: number[]) => Leaf, set?: (vm: VM, v: Leaf) => void, str = false) =>
			this.globalMap.set(n, new CalcCell(str ? "string" : "number", n, get, set));
		const text = (n: string, get: () => string, set?: (vm: VM, v: Leaf) => void) => calc(n, get, set, true);
		calc("RAND", (vm, i) => {
			const m = i[0] ?? 0;
			return m > 0 ? vm.random.big(BigInt(m)) : fail(`RANDの引数に0以下の値(${m})が指定されました`);
		});
		calc("CHARANUM", (vm) => BigInt(vm.characterList.length));
		calc("LINECOUNT", (vm) => BigInt(vm.printer.lineCount));
		calc("ISTIMEOUT", (vm) => vm.isTimeout ? 1n : 0n);
		calc("LASTLOAD_VERSION", (vm) => BigInt(vm.lastLoad.version));
		calc("LASTLOAD_NO", (vm) => BigInt(vm.lastLoad.no));
		calc("__INT_MAX__", () => 2n ** 63n - 1n);
		calc("__INT_MIN__", () => -(2n ** 63n));
		calc("__LINE__", () => 0n);
		const gb = csv.gamebase;
		calc("GAMEBASE_GAMECODE", () => BigInt(gb.code));
		calc("GAMEBASE_VERSION", () => BigInt(gb.version));
		calc("GAMEBASE_ALLOWVERSION", () => BigInt(gb.allowVersion));
		calc("GAMEBASE_DEFAULTCHARA", () => BigInt(gb.defaultChara));
		calc("GAMEBASE_NOITEM", () => BigInt(gb.noItem));
		text("GAMEBASE_AUTHER", () => gb.author);
		text("GAMEBASE_AUTHOR", () => gb.author);
		text("GAMEBASE_INFO", () => gb.info);
		text("GAMEBASE_YEAR", () => gb.year);
		text("GAMEBASE_TITLE", () => gb.title);
		text("GAMEBASE_URL", () => gb.url);
		text("GAMEBASE_VERSIONNAME", () => gb.versionName);
		text("EMUERA_VERSION", () => "1.824.0.0");
		text("LASTLOAD_TEXT", () => this.lastLoad.text);
		text("MONEYLABEL", () => this.config.moneyLabel);
		text("DRAWLINESTR", () => this.repeatToWidth(this.config.drawLine));
		text("__FILE__", () => this.context().fn.head.file);
		text("__FUNCTION__", () => this.context().fn.name);
		text("WINDOW_TITLE", () => this.windowTitle, (vm, v) => {
			vm.windowTitle = String(v);
			vm.printer.push({type: "title", value: vm.windowTitle});
		});
		this.globalMap.set("SAVEDATA_TEXT", new Cell("string", "SAVEDATA_TEXT", []));
	}

	private buildHeader(): void {
		// 定数が後ろの行で定義されていても解決できるまで繰り返す
		let rest = this.headerDims;
		while (rest.length > 0) {
			const next: Dim[] = [];
			let error: unknown;
			for (const d of rest) {
				try { this.globalMap.set(d.name, buildDim(this, d)); } catch (e) { error = e; next.push(d); }
			}
			if (next.length === rest.length) { throw new EraJSError(`#DIM ${next[0].name}: ${(error as Error).message}`, undefined, []); }
			rest = next;
		}
	}

	/** RESETDATA: グローバル変数以外を初期状態に戻す */
	public resetData(): void {
		const {csv} = this.code;
		const dims = new Map(this.headerDims.map((d) => [d.name, d]));
		for (const [name, cell] of this.globalMap) {
			const d = dims.get(name);
			if (d) {
				if (!d.flags.has("GLOBAL") && !d.flags.has("CONST") && !d.flags.has("CHARADATA")) {
					cell.data = buildDim(this, d).data;
				}
			} else if (!cell.isConst && !(cell instanceof CalcCell) && name !== "GLOBAL" && name !== "GLOBALS") {
				cell.clear();
			}
		}
		for (const fn of this.code.fnList) { fn.resetStatics(); }
		const g = (n: string) => this.globalMap.get(n)!;
		g("ITEMPRICE").load(csv.price);
		g("STR").load(csv.names.get("STR")!);
		g("PALAMLV").loadList(this.config.palamLv);
		g("EXPLV").loadList(this.config.expLv);
		g("PBAND").loadList([this.config.pband]);
		g("EJAC").loadList([10000]);
		g("ASSI").loadList([-1]);
		g("TARGET").loadList([1]);
		g("NOITEM").loadList([csv.gamebase.noItem]);
		this.characterList = [];
	}
	public resetGlobal(): void {
		this.globalMap.get("GLOBAL")!.clear();
		this.globalMap.get("GLOBALS")!.clear();
		for (const d of this.headerDims) {
			if (d.flags.has("GLOBAL")) { this.globalMap.get(d.name)!.data = buildDim(this, d).data; }
		}
	}

	/** 変数の実体を探す。2つ目の値がtrueなら、式側で結果を保持してよい */
	public resolve(name: string, scope?: string): [Cell, boolean] {
		const found = this.find(name, scope);
		return found ?? fail(scope ? `変数${name}@${scope}が見つかりません` : `変数${name}は定義されていません`);
	}
	private find(name: string, scope?: string): [Cell, boolean] | null {
		const ctx = this.stack[this.stack.length - 1] as Context | undefined;
		let fn = ctx?.fn;
		if (scope !== undefined) {
			fn = this.fnMap.get(scope) ?? this.eventMap.get(scope)?.[0];
			if (!fn) { return null; }
			fn.prepare(this);
		} else if (ctx && ctx.dynamic.size > 0) {
			const d = ctx.dynamic.get(name);
			if (d) { return [d, false]; }
		}
		if (fn) {
			const s = fn.statics.get(name);
			if (s) { return [s, true]; }
			if (name === "LOCAL" || name === "LOCALS" || name === "ARG" || name === "ARGS") {
				const str = name.endsWith("S");
				const own = name === "LOCAL" ? fn.prop.localSize : name === "LOCALS" ? fn.prop.localsSize : undefined;
				let n = Number(own?.reduce(this) ?? this.code.csv.varSize.get(name)?.[0] ?? (str ? 100 : 1000));
				// 引数の宣言が既定の要素数を超えていれば広げる
				for (const [v] of fn.arg) {
					if (v.name === name && v.index.length > 0) { n = Math.max(n, v.reduceIndex(this)[0] + 1); }
				}
				const cell = new Cell(str ? "string" : "number", name, [Math.max(1, n)]);
				fn.statics.set(name, cell);
				return [cell, true];
			}
		}
		const g = this.globalMap.get(name);
		return g ? [g, true] : null;
	}
	public hasVariable(name: string): boolean {
		return this.find(name) !== null || (this.stack[this.stack.length - 1]?.fn.isDynamic(name) ?? false);
	}
	public int(name: string, i = 0): bigint { return this.globalMap.get(name)!.get(this, i === 0 ? [] : [i]) as bigint; }
	public str(name: string, i = 0): string { return this.globalMap.get(name)!.get(this, i === 0 ? [] : [i]) as string; }
	public set(name: string, v: Leaf, i = 0): void {
		const cell = this.globalMap.get(name)!;
		if (i < cell.size) { cell.set(this, v, i === 0 ? [] : [i]); }
	}
	public setResult(v: bigint, i = 0): void { this.set("RESULT", v, i); }

	public findIndex(variable: string, name: string, pos: number): number | undefined {
		const {index} = this.code.csv;
		let key: string | undefined = INDEX_SOURCE[variable];
		if (variable === "CDFLAG") {
			return index.get("CDFLAG1")!.get(name) ?? index.get("CDFLAG2")!.get(name);
		}
		if (key === undefined) {
			key = [`ERD:${variable}@${pos + 1}`, `ERD:${variable}@${pos}`, `ERD:${variable}`].find((k) => index.get(k)?.has(name));
		}
		return key === undefined ? undefined : index.get(key)?.get(name);
	}
	public nameToIndex(variable: string, name: string, pos: number): bigint {
		const i = this.findIndex(variable, name, pos);
		return i !== undefined ? BigInt(i) : fail(`${variable}の添字"${name}"は変数としてもCSVの項目名としても定義されていません`);
	}
	public csvName(variable: string, i: number): string {
		const {names} = this.code.csv;
		return names.get(INDEX_SOURCE[variable] ?? `ERD:${variable}`)?.get(i) ?? "";
	}

	// ---- キャラクタ ----

	public chara(no: number, what: string): Character {
		return this.characterList[no] ??
			fail(`${what}: キャラクタ登録番号(${no})が範囲外です(登録数${this.characterList.length})`);
	}
	public newChara(t?: Template): Character {
		const c = new Character();
		const def = (n: string) => c.cell(this.globalMap.get(n)!);
		if (this.config.relation !== 0) { def("RELATION").fill(BigInt(this.config.relation)); }
		if (!t) { this.resetStain(c); return c; }
		def("NO").put(0, BigInt(t.no));
		def("ISASSI").put(0, BigInt(t.isAssi));
		def("NAME").put(0, t.name);
		def("CALLNAME").put(0, t.callname === "" && this.config.callnameFallback ? t.name : t.callname);
		def("NICKNAME").put(0, t.nickname);
		def("MASTERNAME").put(0, t.mastername);
		for (const [name, values] of t.ints) {
			const cell = def(name);
			for (const [i, v] of values) { if (i >= 0 && i < cell.size) { cell.put(i, BigInt(v)); } }
		}
		for (const [i, v] of t.ints.get("BASE")!) { if (i < def("MAXBASE").size) { def("MAXBASE").put(i, BigInt(v)); } }
		def("CSTR").load(t.cstr);
		this.resetStain(c);
		return c;
	}
	public addChara(no: number): void {
		const t = this.code.csv.character.get(no) ?? fail(`番号${no}のキャラクタは定義されていません`);
		this.characterList.push(this.newChara(t));
	}
	public addDefaultChara(): void {
		const {character, gamebase} = this.code.csv;
		// 本家は番号ではなくファイル名(CHARA0.CSV)で最初のキャラを決める
		const byFile = (n: number) => [...character.values()].find((t) => new RegExp(`(^|/)CHARA0*${n}([^0-9].*)?\\.CSV$`).test(t.file)) ?? character.get(n);
		this.characterList.push(this.newChara(byFile(0)));
		if (gamebase.defaultChara > 0) { this.characterList.push(this.newChara(byFile(gamebase.defaultChara))); }
	}
	public resetStain(c: Character): void { c.cell(this.globalMap.get("STAIN")!).loadList(this.config.stain); }

	// ---- 共通処理 ----

	public level(name: "PALAMLV" | "EXPLV", v: bigint, maxLv: bigint): bigint {
		for (let i = 0; i < Number(maxLv); ++i) { if (v < this.int(name, i + 1)) { return BigInt(i); } }
		return maxLv;
	}
	public bar(v: bigint, max: bigint, length: bigint): string {
		if (max <= 0n) { fail("BARの最大値が正の値ではありません"); }
		if (length <= 0n || length >= 100n) { fail("BARの長さは1～99でなければなりません"); }
		let n = v * length / max;
		n = n < 0n ? 0n : n > length ? length : n;
		return `[${this.config.bar1.repeat(Number(n))}${this.config.bar2.repeat(Number(length - n))}]`;
	}
	public money(s: string): string { return this.config.moneyFirst ? this.config.moneyLabel + s : s + this.config.moneyLabel; }
	public onSale(i: number): boolean {
		return i >= 0 && i < this.globalMap.get("ITEMSALES")!.size && this.int("ITEMSALES", i) !== 0n && this.csvName("ITEM", i) !== "";
	}
	public get columns(): number { return Math.floor(this.config.windowWidth / (this.config.fontSize / 2)); }
	private specified: {windowWidth: number; printCPerLine: number} | null = null;
	/** 利用者の設定で、ゲームの指定より狭くしている */
	public narrowed = false;
	/** 画面の桁数(半角)を変える。nullでゲームの指定に戻す。狭い時は、横に並べる項目の数も減らす */
	public setColumns(n: number | null): void {
		const c = this.config;
		const {windowWidth, printCPerLine} = this.specified ??= {windowWidth: c.windowWidth, printCPerLine: c.printCPerLine};
		c.windowWidth = windowWidth;
		c.printCPerLine = printCPerLine;
		this.narrowed = n !== null && n < this.columns;
		if (n === null || n === this.columns) { return; }
		// 「この数 - 1」で割るゲームがあるので、2より減らさない
		if (this.narrowed) { c.printCPerLine = Math.min(printCPerLine, Math.max(2, Math.floor(n / (c.printCLength + 1)))); }
		c.windowWidth = Math.ceil(n * c.fontSize / 2);
	}
	public repeatToWidth(s: string): string {
		if (s === "") { return fail("空文字列は繰り返せません"); }
		return s.repeat(Math.max(1, Math.floor(this.columns / byteLen(s))));
	}
	public configValue(name: string): string {
		if (/^(ウィンドウ幅|WINDOW WIDTH)$/i.test(name)) { return String(this.config.windowWidth); }
		const v = this.config.raw.get(name.toUpperCase());
		if (v !== undefined) { return v; }
		const defaults: Record<string, string> = {
			フォントサイズ: String(this.config.fontSize), 一行の高さ: String(this.config.lineHeight),
			ウィンドウ幅: String(this.config.windowWidth), フォント名: this.config.fontName,
			PRINTCを並べる数: String(this.config.printCPerLine), PRINTCの文字数: String(this.config.printCLength),
		};
		return defaults[name] ?? "";
	}
	public isMacro(name: string): boolean { return macros.has(name); }
	public enumerate(names: string[], test: (n: string) => boolean, a: Args): bigint {
		const hit = names.filter(test);
		const dest = a.has(1) ? a.arr(1) : null;
		hit.forEach((n, i) => { if (dest) { if (i < dest.length) { dest.set(i, n); } } else { this.set("RESULTS", n, i); } });
		return BigInt(hit.length);
	}
	public evalText(text: string): Leaf {
		const p = new ExprParser(text);
		const e = p.expr();
		p.end();
		return e.reduce(this);
	}
	public assignText(text: string, v: Leaf): void { new ExprParser(text).variable().assign(this, v); }
	public warnOnce(message: string): void {
		if (this.warned.has(message)) { return; }
		this.warned.add(message);
		this.printer.push({type: "debug", value: message});
	}

	// ---- 実行 ----

	public context(): Context { return this.stack[this.stack.length - 1] ?? fail("実行中の関数がありません"); }
	public pushContext(fn: Fn): Context {
		if (this.stack.length > 2000) { fail(`関数の呼び出しが深すぎます(@${fn.name})`); }
		const c = {fn, dynamic: new Map<string, Cell>()};
		this.stack.push(c);
		return c;
	}
	public popContext(): void { this.stack.pop(); }

	public wrapError(e: unknown, line: Line): Error {
		if (e instanceof EraJSError) { return e; }
		const m = e instanceof RangeError && /call stack/i.test(e.message) ? "関数の呼び出しが深すぎます" : (e as Error).message;
		return new EraJSError(m, line, this.stack.map((c) => "@" + c.fn.name));
	}

	public callMethod(name: string, exprs: Array<Expr | undefined>): Leaf {
		const fn = this.fnMap.get(name);
		if (fn !== undefined) { return fn.call(this, fn.evalArgs(this, exprs)); }
		const m = methods[name];
		return m ? m(this, exprs.length === 0 ? new ArgsClass(this, [], name) : new ArgsClass(this, exprs, name)) : fail(`関数${name}は定義されていません${this.why(name)}`);
	}
	/** 見つからない関数について、分かっている理由を添える */
	public why(name: string): string { const w = this.code.unusable.get(name); return w ? `(${w})` : ""; }

	/** 関数を呼び、戻り値をRESULTへ入れる。画面遷移などはそのまま返す */
	public *callFn(fn: Fn, args: Arg[] = []): EraGenerator {
		const r: Result | null = yield* fn.run(this, args);
		if (r === null) { this.setResult(0n); return null; }
		if (r.type === "return") {
			for (let i = 0; i < r.value.length; ++i) {
				const v = r.value[i];
				if (typeof v === "bigint") { this.setResult(v, i); } else { this.set("RESULTS", v, i); }
			}
			return null;
		}
		if (r.type === "goto") { return fail(`ラベル$${r.label}が見つかりません`); }
		return r.type === "break" || r.type === "continue" ? null : r;
	}
	/** 名前で呼ぶ。optionalで関数が無ければfalse */
	public *call(name: string, optional = false): EraGenerator<Result | null | false> {
		const fn = this.fnMap.get(name);
		if (!fn) { return optional ? false : fail(`関数@${name}が見つかりません${this.why(name)}`); }
		return yield* this.callFn(fn);
	}
	public *callEvent(name: string): EraGenerator {
		const all = this.eventMap.get(name) ?? [];
		const only = all.filter((f) => f.prop.only);
		const groups = only.length > 0 ? [only.slice(0, 1)] :
			[all.filter((f) => f.prop.order === "PRI"), all.filter((f) => f.prop.order === null), all.filter((f) => f.prop.order === "LATER")];
		for (const g of groups) {
			for (const fn of g) {
				const r = yield* this.callFn(fn);
				if (r !== null) { return r; }
				if (fn.prop.single && this.int("RESULT") === 1n) { break; }
			}
		}
		return null;
	}
	public unwind(): void { this.stack = []; }

	private newPrinter(emit: (o: Output[]) => void): void {
		const c = this.config;
		this.printer = new Printer(emit, {
			color: c.foreColor, focus: c.focusColor, font: "", bold: false, italic: false, strike: false, underline: false,
		}, c.backColor, c.printCLength, c.maxLog, (name) => this.graphics.show(name));
	}
	/** 変数を用意する。#DIMの初期値で画面の色などを参照することがあるので、表示先も先に作る */
	public init(emit: (o: Output[]) => void = () => {}): void {
		this.newPrinter(emit);
		this.define();
		this.buildHeader();
		this.resetData();
	}

	public *start(external: External): Session {
		this.external = external;
		this.graphics = new Graphics((op) => this.printer.push({type: "graphics", op}), () => external.getTime(), external.sprites);
		this.init((o) => external.emit(o));
		return yield* this.play();
	}
	/** タイトル画面からやり直す。グローバル変数は残る(本家の「タイトル画面へ戻る」と同じ)。前の実行は捨てること */
	public *toTitle(): Session {
		this.newPrinter((o) => this.external.emit(o));
		this.graphics.reset();
		this.lastInput = {};
		this.unwind();
		this.resetData();
		return yield* this.play();
	}
	private *play(): Session {
		this.printer.push({type: "background", color: this.config.backColor});
		this.printer.push({type: "title", value: this.windowTitle});
		try {
			return {restart: yield* runScenes(this)};
		} finally {
			// エラーで止まった時も、そこまでの表示は画面に出す
			this.printer.newline(false);
			this.printer.flush();
		}
	}
}

import {Args as ArgsClass} from "./statement/methods";
export {Variable};
