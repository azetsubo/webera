import {fail} from "../error";
import {type Expr, Variable} from "../expr";
import {colorByName, escapeHtml, plainText} from "../html";
import ExprParser, {parseForm} from "../parser/expr";
import {regex} from "../regex";
import * as save from "../save";
import {byteLen, byteToIndex, strToInt, subBytes, toFull, toHalf} from "../strutil";
import type {Leaf} from "../value";
import type VM from "../vm";
import {tableMethods} from "./datatable";

export type ArrayRef = {type: "number" | "string"; length: number; get(i: number): Leaf; set(i: number, v: Leaf): void};

/** 命令・関数の引数。必要になった時に評価する */
export class Args {
	public n: number;
	public constructor(private vm: VM, public exprs: Array<Expr | undefined>, private name: string) { this.n = exprs.length; }

	public has(i: number): boolean { return this.exprs[i] !== undefined; }
	public val(i: number): Leaf {
		return this.exprs[i]?.reduce(this.vm) ?? fail(`${this.name}の第${i + 1}引数がありません`);
	}
	public int(i: number, def?: bigint): bigint {
		if (this.exprs[i] === undefined && def !== undefined) { return def; }
		const v = this.val(i);
		return typeof v === "bigint" ? v : fail(`${this.name}の第${i + 1}引数は数値でなければなりません`);
	}
	public num(i: number, def?: number): number { return Number(this.int(i, def === undefined ? undefined : BigInt(def))); }
	public str(i: number, def?: string): string {
		if (this.exprs[i] === undefined && def !== undefined) { return def; }
		const v = this.val(i);
		return typeof v === "string" ? v : fail(`${this.name}の第${i + 1}引数は文字列でなければなりません`);
	}
	public v(i: number): Variable {
		const e = this.exprs[i];
		return e instanceof Variable ? e : fail(`${this.name}の第${i + 1}引数は変数でなければなりません`);
	}
	public keyword(i: number): string {
		const e = this.exprs[i];
		return e instanceof Variable ? e.name : "";
	}
	/** 変数の最後の次元を配列として見る */
	public arr(i: number): ArrayRef {
		const v = this.v(i);
		const cell = v.getCell(this.vm);
		const index = v.reduceIndex(this.vm);
		const dims = cell.dims;
		const depth = Math.max(0, dims.length - 1);
		let base: number[];
		if (cell.isChar) {
			const full = index.length > dims.length || (index.length > 0 && index.length === dims.length && dims.length > 1);
			base = [full ? index[0] : Number(this.vm.int("TARGET")), ...index.slice(full ? 1 : 0, (full ? 1 : 0) + depth)];
		} else {
			base = index.slice(0, depth);
			while (base.length < depth) { base.push(0); }
		}
		const vm = this.vm;
		return {
			type: cell.type, length: dims[dims.length - 1] ?? 1,
			get: (k) => cell.get(vm, [...base, k]),
			set: (k, x) => { cell.set(vm, x, [...base, k]); },
		};
	}
	/** キャラクタ変数を、キャラ番号を添字とする配列として見る */
	public byChara(i: number): ArrayRef {
		const v = this.v(i);
		const cell = v.getCell(this.vm);
		if (!cell.isChar) { fail(`${this.name}の第${i + 1}引数はキャラクタ変数でなければなりません`); }
		const index = v.reduceIndex(this.vm);
		const elem = index.length > cell.dims.length ? index.slice(1) : index;
		while (elem.length < cell.dims.length) { elem.push(0); } // 省くとキャラ番号が添字と取り違えられる
		const vm = this.vm;
		return {
			type: cell.type, length: vm.characterList.length,
			get: (k) => cell.get(vm, [k, ...elem]), set: (k, x) => { cell.set(vm, x, [k, ...elem]); },
		};
	}
	/** [開始, 終了) を配列の範囲内に収める */
	public range(from: number, length: number): [number, number] {
		return [Math.max(0, this.num(from, 0)), Math.min(length, this.num(from + 1, length))];
	}
}

type Method = (vm: VM, a: Args) => Leaf;
const bool = (v: boolean) => v ? 1n : 0n;
const rgb = (hex: string) => BigInt("0x" + hex);
const p2 = (v: number, n = 2) => String(v).padStart(n, "0");

function fold(a: Args, arr: ArrayRef, f: (x: bigint, y: bigint) => bigint, init?: bigint): bigint {
	const [s, e] = a.range(1, arr.length);
	let r = init;
	for (let i = s; i < e; ++i) { const v = arr.get(i) as bigint; r = r === undefined ? v : f(r, v); }
	return r ?? 0n;
}
const min = (x: bigint, y: bigint) => x < y ? x : y;
const max = (x: bigint, y: bigint) => x > y ? x : y;
const add = (x: bigint, y: bigint) => BigInt.asIntN(64, x + y);

function count(a: Args, arr: ArrayRef): bigint {
	const v = a.val(1);
	const [s, e] = a.range(2, arr.length);
	let n = 0n;
	for (let i = s; i < e; ++i) { if (arr.get(i) === v) { ++n; } }
	return n;
}
function within(a: Args, arr: ArrayRef): bigint {
	const [lo, hi] = [a.int(1), a.int(2)];
	const [s, e] = a.range(3, arr.length);
	let n = 0n;
	for (let i = s; i < e; ++i) { const v = arr.get(i) as bigint; if (v >= lo && v < hi) { ++n; } }
	return n;
}
function findChara(a: Args, last: boolean): bigint {
	const arr = a.byChara(0);
	const v = a.val(1);
	const [s, e] = a.range(2, arr.length);
	if (last) { for (let i = e - 1; i >= s; --i) { if (arr.get(i) === v) { return BigInt(i); } } }
	else { for (let i = s; i < e; ++i) { if (arr.get(i) === v) { return BigInt(i); } } }
	return -1n;
}
function findElement(a: Args, last: boolean): bigint {
	const arr = a.arr(0);
	const v = a.val(1);
	const [s, e] = a.range(2, arr.length);
	const exact = a.int(4, 0n) !== 0n;
	const re = typeof v === "string" ? regex(exact ? `^(?:${v})$` : v) : null;
	const hit = (i: number) => re ? re.test(arr.get(i) as string) : arr.get(i) === v;
	if (last) { for (let i = e - 1; i >= s; --i) { if (hit(i)) { return BigInt(i); } } }
	else { for (let i = s; i < e; ++i) { if (hit(i)) { return BigInt(i); } } }
	return -1n;
}
function isqrt(v: bigint): bigint {
	if (v < 0n) { return fail("SQRTに負の値は使えません"); }
	return BigInt(Math.floor(Math.sqrt(Number(v))));
}
/** .NETの数値書式のうち、よく使われるもの */
function format(v: bigint, f: string): string {
	const neg = v < 0n;
	const digits = (neg ? -v : v).toString();
	const comma = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
	const sign = neg ? "-" : "";
	const m = /^([DNFXGCP])(\d*)$/i.exec(f);
	if (m) {
		const n = parseInt(m[2] || "-1");
		switch (m[1].toUpperCase()) {
			case "D": return sign + digits.padStart(n, "0");
			case "N": return sign + comma(digits) + (n === 0 ? "" : "." + "0".repeat(n < 0 ? 2 : n));
			case "F": return sign + digits + (n === 0 ? "" : "." + "0".repeat(n < 0 ? 2 : n));
			case "X": {
				const h = BigInt.asUintN(64, v).toString(16).padStart(n, "0");
				return m[1] === "X" ? h.toUpperCase() : h;
			}
			default: return v.toString();
		}
	}
	const sections = f.split(";");
	const sec = neg && sections[1] ? sections[1] : v === 0n && sections[2] !== undefined ? sections[2] : sections[0];
	const lead = neg && !sections[1] ? "-" : "";
	const spec = /[#0][#0,]*/.exec(sec);
	if (!spec) { return lead + sec.replace(/['"\\]/g, ""); }
	const zeros = (spec[0].match(/0/g) ?? []).length;
	let body = digits === "0" ? "" : digits;
	body = body.padStart(zeros, "0");
	if (/[#0],[#0]/.test(spec[0])) { body = comma(body); }
	return lead + (sec.slice(0, spec.index) + body + sec.slice(spec.index + spec[0].length)).replace(/['"\\]/g, "");
}
function template(vm: VM, a: Args) {
	return vm.code.csv.character.get(a.num(0)) ?? fail(`番号${a.num(0)}のキャラクタは定義されていません`);
}
const csvInt = (key: string): Method => (vm, a) => {
	const e = a.exprs[1];
	const i = new Variable(key, [{reduce: () => 0n}, e ?? fail(`CSV${key}の第2引数がありません`)]).reduceIndex(vm)[1];
	return BigInt(template(vm, a).ints.get(key)!.get(i) ?? 0);
};
/** SAVECHARA・SAVEVARで作ったファイルを探す。*と?が使える */
function findFiles(vm: VM, kind: "chara" | "var", pattern: string): bigint {
	const re = new RegExp(`^dat/${kind}_(${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")})\\.dat$`, "i");
	const hit = [...vm.external.listFiles?.() ?? []].map((n) => re.exec(n)?.[1] ?? "").filter((n) => n !== "").sort();
	hit.forEach((n, i) => vm.set("RESULTS", n, i));
	return BigInt(hit.length);
}
const maps = (vm: VM) => vm.maps;

export const methods: Record<string, Method> = {
	// 数値
	ABS: (_, a) => a.int(0) < 0n ? -a.int(0) : a.int(0),
	SIGN: (_, a) => { const v = a.int(0); return v > 0n ? 1n : v < 0n ? -1n : 0n; },
	POWER: (_, a) => {
		const [x, y] = [a.int(0), a.int(1)];
		if (y < 0n) { return BigInt(Math.trunc(Number(x) ** Number(y))); }
		if (y > 63n && x !== 0n && x !== 1n && x !== -1n) { return fail("POWERの結果が64ビット整数の範囲を超えました"); }
		const r = x === -1n ? (y % 2n === 0n ? 1n : -1n) : x === 0n || x === 1n ? (y === 0n ? 1n : x) : x ** y;
		return r === BigInt.asIntN(64, r) ? r : fail("POWERの結果が64ビット整数の範囲を超えました");
	},
	SQRT: (_, a) => isqrt(a.int(0)),
	CBRT: (_, a) => BigInt(Math.floor(Math.cbrt(a.num(0)))),
	LOG: (_, a) => a.int(0) <= 0n ? fail("LOGの引数は正の値でなければなりません") : BigInt(Math.trunc(Math.log(a.num(0)))),
	LOG10: (_, a) => a.int(0) <= 0n ? fail("LOG10の引数は正の値でなければなりません") : BigInt(Math.trunc(Math.log10(a.num(0)))),
	EXPONENT: (_, a) => BigInt(Math.trunc(Math.exp(a.num(0)))),
	MAX: (_, a) => a.exprs.map((_e, i) => a.int(i)).reduce(max),
	MIN: (_, a) => a.exprs.map((_e, i) => a.int(i)).reduce(min),
	LIMIT: (_, a) => { const v = a.int(0); return v < a.int(1) ? a.int(1) : v > a.int(2) ? a.int(2) : v; },
	INRANGE: (_, a) => bool(a.int(0) >= a.int(1) && a.int(0) <= a.int(2)),
	GETBIT: (_, a) => (a.int(0) >> a.int(1)) & 1n,
	RAND: (vm, a) => {
		const lo = a.n > 1 ? a.int(0, 0n) : 0n;
		const hi = a.n > 1 ? a.int(1) : a.int(0);
		return hi <= lo ? fail(`RANDの範囲(${lo}～${hi})が正しくありません`) : lo + vm.random.big(hi - lo);
	},
	CONVERT: (_, a) => {
		const base = a.num(1);
		if (![2, 8, 10, 16].includes(base)) { fail("CONVERTの基数は2, 8, 10, 16のいずれかです"); }
		return (base === 10 ? a.int(0) : BigInt.asUintN(64, a.int(0))).toString(base);
	},
	GETPALAMLV: (vm, a) => vm.level("PALAMLV", a.int(0), a.int(1)),
	GETEXPLV: (vm, a) => vm.level("EXPLV", a.int(0), a.int(1)),

	// 配列
	SUMARRAY: (_, a) => fold(a, a.arr(0), add, 0n),
	MAXARRAY: (_, a) => fold(a, a.arr(0), max),
	MINARRAY: (_, a) => fold(a, a.arr(0), min),
	SUMCARRAY: (_, a) => fold(a, a.byChara(0), add, 0n),
	MAXCARRAY: (_, a) => fold(a, a.byChara(0), max),
	MINCARRAY: (_, a) => fold(a, a.byChara(0), min),
	MATCH: (_, a) => count(a, a.arr(0)),
	CMATCH: (_, a) => count(a, a.byChara(0)),
	INRANGEARRAY: (_, a) => within(a, a.arr(0)),
	INRANGECARRAY: (_, a) => within(a, a.byChara(0)),
	GROUPMATCH: (_, a) => { const v = a.val(0); return BigInt(a.exprs.filter((_e, i) => i > 0 && a.val(i) === v).length); },
	NOSAMES: (_, a) => { const v = a.exprs.map((_e, i) => a.val(i)); return bool(new Set(v).size === v.length); },
	ALLSAMES: (_, a) => bool(new Set(a.exprs.map((_e, i) => a.val(i))).size === 1),
	FINDELEMENT: (_, a) => findElement(a, false),
	FINDLASTELEMENT: (_, a) => findElement(a, true),
	VARSIZE: (vm, a) => {
		const c = vm.resolve(a.str(0).toUpperCase())[0];
		const d = a.num(1, 0);
		return BigInt(c.dims[d < 0 ? 0 : d] ?? fail("VARSIZEの次元が正しくありません"));
	},
	ARRAYMSORT: (_, a) => {
		const list = a.exprs.map((_e, i) => a.arr(i));
		const key = list[0];
		let n = 0;
		while (n < key.length && key.get(n) !== (key.type === "number" ? 0n : "")) { ++n; }
		if (list.some((l) => l.length < n)) { return 0n; }
		const order = Array.from({length: n}, (_x, i) => i).sort((x, y) => key.get(x) < key.get(y) ? -1 : key.get(x) > key.get(y) ? 1 : 0);
		for (const l of list) { const old = order.map((i) => l.get(i)); old.forEach((v, i) => { l.set(i, v); }); }
		return 1n;
	},

	// キャラクタ
	FINDCHARA: (_, a) => findChara(a, false),
	FINDLASTCHARA: (_, a) => findChara(a, true),
	GETCHARA: (vm, a) => {
		const no = a.int(0);
		const def = vm.globalMap.get("NO")!;
		return BigInt(vm.characterList.findIndex((c) => c.cell(def).at(0) === no));
	},
	GETSPCHARA: () => -1n,
	EXISTCSV: (vm, a) => bool(vm.code.csv.character.has(a.num(0))),
	CSVNAME: (vm, a) => template(vm, a).name,
	CSVCALLNAME: (vm, a) => template(vm, a).callname,
	CSVNICKNAME: (vm, a) => template(vm, a).nickname,
	CSVMASTERNAME: (vm, a) => template(vm, a).mastername,
	CSVCSTR: (vm, a) => template(vm, a).cstr.get(new Variable("CSTR", [{reduce: () => 0n}, a.exprs[1]!]).reduceIndex(vm)[1]) ?? "",
	CSVBASE: csvInt("BASE"), CSVABL: csvInt("ABL"), CSVMARK: csvInt("MARK"), CSVEXP: csvInt("EXP"),
	CSVRELATION: csvInt("RELATION"), CSVTALENT: csvInt("TALENT"), CSVCFLAG: csvInt("CFLAG"),
	CSVEQUIP: csvInt("EQUIP"), CSVJUEL: csvInt("JUEL"),

	// 文字列
	STRLENS: (_, a) => BigInt(byteLen(a.str(0))),
	STRLENSU: (_, a) => BigInt(a.str(0).length),
	SUBSTRING: (_, a) => subBytes(a.str(0), a.num(1, 0), a.num(2, -1)),
	SUBSTRINGU: (_, a) => {
		const s = a.str(0);
		const start = Math.max(0, a.num(1, 0));
		const n = a.num(2, -1);
		return n < 0 ? s.slice(start) : s.substr(start, n);
	},
	CHARATU: (_, a) => a.str(0)[a.num(1)] ?? "",
	STRFIND: (_, a) => {
		const s = a.str(0);
		const from = byteToIndex(s, a.num(2, 0));
		const i = from >= s.length ? -1 : s.indexOf(a.str(1), from);
		return BigInt(i < 0 ? -1 : byteLen(s.slice(0, i)));
	},
	STRFINDU: (_, a) => {
		const from = a.num(2, 0);
		return BigInt(from < 0 || from >= a.str(0).length ? -1 : a.str(0).indexOf(a.str(1), from));
	},
	STRCOUNT: (_, a) => BigInt([...a.str(0).matchAll(regex(a.str(1), "g"))].length),
	REPLACE: (vm, a) => {
		const mode = a.num(3, 0);
		if (mode === 1) { // EM拡張: 配列の値で順に置換
			const arr = vm.resolve(a.str(2).toUpperCase())[0];
			let i = 0;
			return a.str(0).replace(regex(a.str(1), "g"), () => String(i < arr.size ? arr.at(i++) : ""));
		}
		if (mode === 2) { return a.str(0).split(a.str(1)).join(a.str(2)); }
		return a.str(0).replace(regex(a.str(1), "g"), a.str(2).replace(/\$\{(\w+)\}/g, "$<$1>").replace(/\$0/g, "$$&"));
	},
	REGEXPMATCH: (vm, a) => {
		const all = [...a.str(0).matchAll(regex(a.str(1), "g"))];
		if (a.n >= 3) {
			const groups = regex(a.str(1) + "|").exec("")!.length;
			if (a.n >= 4) { a.v(2).assign(vm, BigInt(groups)); } else if (a.int(2) !== 0n) { vm.setResult(BigInt(groups), 1); } else { return BigInt(all.length); }
			const dest = a.n >= 4 ? a.arr(3) : {length: vm.globalMap.get("RESULTS")!.size, set: (i: number, v: Leaf) => { vm.set("RESULTS", v, i); }};
			all.flatMap((m) => [...m].map((g) => (g as string | undefined) ?? "")).slice(0, dest.length).forEach((g, i) => { dest.set(i, g); });
		}
		return BigInt(all.length);
	},
	ESCAPE: (_, a) => a.str(0).replace(/[\\*+?|{[()^$.#\s]/g, "\\$&"),
	TOSTR: (_, a) => a.n > 1 ? format(a.int(0), a.str(1)) : String(a.int(0)),
	TOINT: (_, a) => strToInt(a.str(0)) ?? 0n,
	ISNUMERIC: (_, a) => bool(strToInt(a.str(0)) !== null),
	TOUPPER: (_, a) => a.str(0).toUpperCase(),
	TOLOWER: (_, a) => a.str(0).toLowerCase(),
	TOHALF: (_, a) => toHalf(a.str(0)),
	TOFULL: (_, a) => toFull(a.str(0)),
	UNICODE: (_, a) => String.fromCodePoint(a.num(0)),
	UNICODEBYTE: (_, a) => BigInt(new TextEncoder().encode(a.str(0)).length),
	ENCODETOUNI: (_, a) => a.str(0) === "" ? -1n : BigInt(a.str(0).codePointAt(a.num(1, 0)) ?? fail("ENCODETOUNIの位置が範囲外です")),
	STRFORM: (vm, a) => parseForm(a.str(0)).reduce(vm),
	STRJOIN: (_, a) => {
		const arr = a.arr(0);
		const start = a.num(2, 0);
		const n = a.num(3, arr.length - start);
		return Array.from({length: Math.max(0, Math.min(n, arr.length - start))}, (_x, i) => String(arr.get(start + i))).join(a.str(1, ","));
	},
	BARSTR: (vm, a) => vm.bar(a.int(0), a.int(1), a.int(2)),
	MONEYSTR: (vm, a) => vm.money(a.has(1) ? format(a.int(0), a.str(1)) : String(a.int(0))),
	GETLINESTR: (vm, a) => vm.repeatToWidth(a.str(0)),
	HTML_ESCAPE: (_, a) => escapeHtml(a.str(0)),
	HTML_TOPLAINTEXT: (_, a) => plainText(a.str(0)),
	HTML_STRINGLEN: (vm, a) => BigInt(byteLen(plainText(a.str(0).split(/<br\s*\/?>/i)[0])) * (a.int(1, 0n) === 0n ? 1 : vm.config.fontSize / 2)),
	HTML_GETPRINTEDSTR: (vm, a) => escapeHtml(vm.printer.getLine(a.num(0, 0))),
	HTML_POPPRINTINGSTR: () => "",
	GETDISPLAYLINE: (vm, a) => vm.printer.getLine(vm.printer.lineCount - 1 - a.num(0)),

	// 表示状態
	GETCOLOR: (vm) => rgb(vm.printer.style.color),
	GETDEFCOLOR: (vm) => rgb(vm.printer.base.color),
	GETFOCUSCOLOR: (vm) => rgb(vm.printer.base.focus),
	GETBGCOLOR: (vm) => rgb(vm.printer.background),
	GETDEFBGCOLOR: (vm) => rgb(vm.printer.baseBackground),
	COLOR_FROMNAME: (_, a) => { const c = colorByName(a.str(0)); return c === null ? -1n : rgb(c); },
	COLOR_FROMRGB: (_, a) => (a.int(0) << 16n) | (a.int(1) << 8n) | a.int(2),
	GETSTYLE: (vm) => { const s = vm.printer.style; return BigInt((s.bold ? 1 : 0) | (s.italic ? 2 : 0) | (s.strike ? 4 : 0) | (s.underline ? 8 : 0)); },
	GETFONT: (vm) => vm.printer.style.font || vm.config.fontName,
	CHKFONT: () => 0n,
	CURRENTALIGN: (vm) => vm.printer.align,
	CURRENTREDRAW: (vm) => bool(vm.printer.draw),
	LINEISEMPTY: (vm) => bool(vm.printer.isLineStart),
	PRINTCPERLINE: (vm) => BigInt(vm.config.printCPerLine),
	PRINTCLENGTH: (vm) => BigInt(vm.config.printCLength),
	ISSKIP: (vm) => bool(vm.printer.skip),
	MOUSESKIP: () => 0n, MESSKIP: () => 0n,
	CLIENTWIDTH: (vm) => BigInt(vm.config.windowWidth),
	CLIENTHEIGHT: () => 480n,
	GETCONFIG: (vm, a) => BigInt(strToInt(vm.configValue(a.str(0))) ?? (/^(YES|TRUE)$/i.test(vm.configValue(a.str(0))) ? 1n : 0n)),
	GETCONFIGS: (vm, a) => vm.configValue(a.str(0)),

	// セーブ・時刻
	CHKDATA: (vm, a) => { const c = save.check(vm, a.num(0)); vm.set("RESULTS", c.text); return BigInt(c.state); },
	FIND_CHARADATA: (vm, a) => findFiles(vm, "chara", a.str(0, "*")),
	FIND_VARDATA: (vm, a) => findFiles(vm, "var", a.str(0, "*")),
	CHKCHARADATA: (vm, a) => { const c = save.checkFile(vm, "chara", a.str(0)); vm.set("RESULTS", c.text); return BigInt(c.state); },
	CHKVARDATA: (vm, a) => { const c = save.checkFile(vm, "var", a.str(0)); vm.set("RESULTS", c.text); return BigInt(c.state); },
	CHKGLOBALDATA: (vm) => { const c = save.checkFile(vm, "global", ""); vm.set("RESULTS", c.text); return BigInt(c.state); },
	SAVENOS: (vm) => BigInt(vm.config.saveDataNos),
	SAVETEXT: (vm, a) => {
		vm.external.setFile(typeof a.val(1) === "bigint" ? `txt${p2(a.num(1))}.txt` : `text/${a.str(1)}`, a.str(0));
		return 1n;
	},
	LOADTEXT: (vm, a) => vm.external.getFile(typeof a.val(0) === "bigint" ? `txt${p2(a.num(0))}.txt` : `text/${a.str(0)}`) ??
		(typeof a.val(0) === "string" ? vm.external.gameText?.(a.str(0)) : null) ?? "",
	GETTIME: (vm) => {
		const d = new Date(vm.external.getTime());
		const [y, mo, da, h, mi, s, ms] = [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()];
		vm.set("RESULTS", `${y}年${p2(mo)}月${p2(da)}日 ${p2(h)}:${p2(mi)}:${p2(s)}`);
		return BigInt(`${y}${p2(mo)}${p2(da)}${p2(h)}${p2(mi)}${p2(s)}${p2(ms, 3)}`);
	},
	GETTIMES: (vm) => {
		const d = new Date(vm.external.getTime());
		return `${d.getFullYear()}/${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
	},
	/** 西暦1年1月1日からの経過(現地時刻) */
	GETMILLISECOND: (vm) => { const t = vm.external.getTime(); return BigInt(t - new Date(t).getTimezoneOffset() * 60000) + 62135596800000n; },
	GETSECOND: (vm) => { const t = vm.external.getTime(); return (BigInt(t - new Date(t).getTimezoneOffset() * 60000) + 62135596800000n) / 1000n; },

	// 名前・関数の問い合わせ
	GETNUM: (vm, a) => {
		const v = a.v(0);
		const i = vm.findIndex(v.name, a.str(1), Math.max(0, a.num(2, 1) - 1));
		return BigInt(i ?? -1);
	},
	GETNUMB: (vm, a) => BigInt(vm.findIndex(a.str(0).toUpperCase(), a.str(1), 0) ?? -1),
	ERDNAME: (vm, a) => vm.csvName(a.v(0).name, a.num(1)),
	EXISTFUNCTION: (vm, a) => {
		const fn = vm.fnMap.get(a.str(0).toUpperCase());
		return !fn ? 0n : fn.prop.method === "number" ? 2n : fn.prop.method === "string" ? 3n : 1n;
	},
	EXISTMETH: (vm, a) => {
		const fn = vm.fnMap.get(a.str(0).toUpperCase());
		return fn?.prop.method === "number" ? 1n : fn?.prop.method === "string" ? 2n : 0n;
	},
	GETMETH: (vm, a) => vm.fnMap.has(a.str(0).toUpperCase()) ? vm.callMethod(a.str(0).toUpperCase(), a.exprs.slice(2)) : a.int(1, 0n),
	GETMETHS: (vm, a) => vm.fnMap.has(a.str(0).toUpperCase()) ? vm.callMethod(a.str(0).toUpperCase(), a.exprs.slice(2)) : a.str(1, ""),
	EXISTVAR: (vm, a) => {
		const name = a.str(0).toUpperCase();
		if (!vm.hasVariable(name)) { return 0n; }
		const c = vm.resolve(name)[0];
		return BigInt((c.type === "number" ? 1 : 2) | (c.isConst ? 4 : 0) | (c.dims.length === 2 ? 8 : 0) | (c.dims.length === 3 ? 16 : 0));
	},
	ISDEFINED: (vm, a) => bool(vm.isMacro(a.str(0).toUpperCase())),
	GETVAR: (vm, a) => vm.evalText(a.str(0)),
	GETVARS: (vm, a) => vm.evalText(a.str(0)),
	SETVAR: (vm, a) => { vm.assignText(a.str(0), a.val(1)); return 1n; },
	ENUMFUNCBEGINSWITH: (vm, a) => vm.enumerate([...vm.fnMap.keys()], (n) => n.startsWith(a.str(0).toUpperCase()), a),
	ENUMFUNCENDSWITH: (vm, a) => vm.enumerate([...vm.fnMap.keys()], (n) => n.endsWith(a.str(0).toUpperCase()), a),
	ENUMFUNCWITH: (vm, a) => vm.enumerate([...vm.fnMap.keys()], (n) => n.includes(a.str(0).toUpperCase()), a),
	ENUMVARBEGINSWITH: (vm, a) => vm.enumerate([...vm.globalMap.keys()], (n) => n.startsWith(a.str(0).toUpperCase()), a),
	ENUMVARENDSWITH: (vm, a) => vm.enumerate([...vm.globalMap.keys()], (n) => n.endsWith(a.str(0).toUpperCase()), a),
	ENUMVARWITH: (vm, a) => vm.enumerate([...vm.globalMap.keys()], (n) => n.includes(a.str(0).toUpperCase()), a),
	VARSETEX: (vm, a) => {
		const p = new ExprParser(a.str(0));
		const v = p.variable();
		p.end();
		const cell = v.getCell(vm);
		if (cell.isConst) { fail(`VARSETEX: 定数${cell.name}は変更できません`); }
		const value = a.has(1) ? a.val(1) : cell.type === "number" ? 0n : "";
		if ((typeof value === "string") !== (cell.type === "string")) { fail(`VARSETEX: 変数${cell.name}と値の型が一致しません`); }
		const index = v.reduceIndex(vm).slice(cell.isChar ? 1 : 0);
		const {dims} = cell;
		const n = dims.length;
		if (n === 0) { return 1n; }
		// 文字列の多次元配列では「全次元」の指定が効かない。3次元で終わりを省くと何もしない。どちらも本家の動作
		const all = a.int(2, 1n) !== 0n && cell.type === "number";
		const from = Math.max(a.num(3, 0), n > 1 ? index[n - 1] ?? 0 : 0);
		const to = Math.min(a.num(4, n === 3 ? 0 : dims[n - 1]), dims[n - 1]);
		const rows: number[][] = n === 1 ? [[]] : n === 2 ?
			(all ? Array.from({length: dims[0]}, (_, i) => [i]) : [[index[0] ?? 0]]) :
			(all ? Array.from({length: dims[0] * dims[1]}, (_, i) => [Math.floor(i / dims[1]), i % dims[1]]) : [[index[0] ?? 0, index[1] ?? 0]]);
		for (const r of rows) { for (let i = from; i < to; ++i) { cell.set(vm, value, [...(cell.isChar ? [0] : []), ...r, i]); } }
		return 1n;
	},
	GETDOINGFUNCTION: (vm) => vm.context().fn.name,

	// 連想配列(EM拡張)
	MAP_CREATE: (vm, a) => { if (maps(vm).has(a.str(0))) { return 0n; } maps(vm).set(a.str(0), new Map()); return 1n; },
	MAP_EXIST: (vm, a) => bool(maps(vm).has(a.str(0))),
	MAP_RELEASE: (vm, a) => { maps(vm).delete(a.str(0)); return 1n; },
	MAP_GET: (vm, a) => maps(vm).get(a.str(0))?.get(a.str(1)) ?? "",
	MAP_SET: (vm, a) => { const m = maps(vm).get(a.str(0)); m?.set(a.str(1), a.str(2)); return m ? 1n : -1n; },
	MAP_HAS: (vm, a) => { const m = maps(vm).get(a.str(0)); return m ? bool(m.has(a.str(1))) : -1n; },
	MAP_REMOVE: (vm, a) => { const m = maps(vm).get(a.str(0)); m?.delete(a.str(1)); return m ? 1n : -1n; },
	MAP_CLEAR: (vm, a) => { const m = maps(vm).get(a.str(0)); m?.clear(); return m ? 1n : -1n; },
	MAP_SIZE: (vm, a) => BigInt(maps(vm).get(a.str(0))?.size ?? -1),
	MAP_GETKEYS: (vm, a) => {
		const keys = [...maps(vm).get(a.str(0))?.keys() ?? []];
		if (a.n === 1) { return keys.join(","); }
		const dest = a.n >= 3 ? a.arr(1) : null;
		keys.forEach((k, i) => { if (dest) { if (i < dest.length) { dest.set(i, k); } } else { vm.set("RESULTS", k, i); } });
		vm.setResult(BigInt(keys.length));
		return keys[0] ?? "";
	},

	// 画像(表示のみ対応)
	SPRITECREATED: (vm, a) => bool(vm.external.sprite?.(a.str(0)) != null),
	SPRITEWIDTH: (vm, a) => BigInt(vm.external.sprite?.(a.str(0))?.width ?? 0),
	SPRITEHEIGHT: (vm, a) => BigInt(vm.external.sprite?.(a.str(0))?.height ?? 0),
	EXISTFILE: (vm, a) => bool(vm.external.exists?.(a.str(0)) ?? false),
	EXISTSOUND: (vm, a) => bool(vm.external.exists?.("sound/" + a.str(0)) ?? false),
	GETMEMORYUSAGE: () => 0n, CLEARMEMORY: () => 0n,
	ISACTIVE: () => 1n,
	OUTPUTLOG: () => 1n,
	MOUSEX: () => 0n, MOUSEY: () => 0n, MOUSEB: () => "",
	GETKEY: () => 0n, GETKEYTRIGGERED: () => 0n,
	GETTEXTBOX: () => "", SETTEXTBOX: () => 1n, MOVETEXTBOX: () => 1n, RESUMETEXTBOX: () => 1n,
};

Object.assign(methods, tableMethods);

/** 描画キャンバス等、ブラウザ版では失敗(0)を返して続行させる関数 */
export const STUBBED = ("GCREATE GCREATEFROMFILE GCREATED GDISPOSE GCLEAR GFILLRECTANGLE GDRAWG GDRAWGWITHMASK GDRAWGWITHROTATE GDRAWSPRITE GDRAWTEXT " +
	"GDRAWLINE GDASHSTYLE GSETCOLOR GGETCOLOR GSETBRUSH GSETFONT GSETPEN GGETPEN GGETPENWIDTH GGETBRUSH GGETFONTSIZE GGETFONTSTYLE GGETTEXTSIZE " +
	"GWIDTH GHEIGHT GROTATE GSAVE GLOAD SPRITECREATE SPRITEDISPOSE SPRITEDISPOSEALL SPRITEMOVE SPRITESETPOS SPRITEPOSX SPRITEPOSY SPRITEGETCOLOR " +
	"SPRITEANIMECREATE SPRITEANIMEADDFRAME SETANIMETIMER CBGSETG CBGSETSPRITE CBGSETBMAPG CBGSETBUTTONSPRITE BITMAP_CACHE_ENABLE " +
	"HOTKEY_STATE HOTKEY_STATE_INIT FLOWINPUT FLOWINPUTS").split(" ");
for (const n of STUBBED) {
	methods[n] ??= (vm) => { vm.warnOnce(`${n}はブラウザ版では未対応です(0を返します)`); return 0n; };
}

/** 値を返せないと処理が壊れるので、使われた時点で未対応と伝えて止める */
export const UNSUPPORTED = ("ARRAYMSORTEX ENUMFILES GGETFONT HTML_STRINGLINES HTML_SUBSTRING MAP_FROMXML MAP_TOXML " +
	"DT_FROMXML DT_NOCASE DT_SELECT DT_TOXML " +
	"XML_ADDATTRIBUTE XML_ADDATTRIBUTE_BYNAME XML_ADDNODE XML_ADDNODE_BYNAME XML_DOCUMENT XML_EXIST XML_GET XML_GET_BYNAME XML_RELEASE " +
	"XML_REMOVEATTRIBUTE XML_REMOVEATTRIBUTE_BYNAME XML_REMOVENODE XML_REMOVENODE_BYNAME XML_REPLACE XML_REPLACE_BYNAME XML_SET XML_SET_BYNAME " +
	"XML_TOSTR").split(" ");
for (const n of UNSUPPORTED) { methods[n] ??= () => fail(`${n}はweberaでは未対応です`); }
