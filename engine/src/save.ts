import {Cell, type Character, type Shaped} from "./value";
import type VM from "./vm";
import {fail} from "./error";
import type {EraGenerator, Result} from "./statement";
import {input} from "./statement/commands";

type Vars = Record<string, unknown>;
export type SaveFile<V = unknown> = {format: "webera"; kind: string; code: number; version: number; text: string; vars: Record<string, V>; charas?: Record<string, V>[]};
export type Check = {state: 0 | 1 | 2 | 3 | 4; text: string};

const AUTO = 99;
const pad = (i: number) => String(i).padStart(2, "0");
export const gameFile = (i: number) => `save${pad(i)}.sav`;
const GLOBAL = "global.sav";

/** セーブ対象の組み込み変数 */
const SAVED = ("DAY MONEY ITEM FLAG TFLAG UP PALAMLV EXPLV EJAC DOWN RESULT COUNT TARGET ASSI MASTER NOITEM LOSEBASE " +
	"SELECTCOM ASSIPLAY PREVCOM TIME ITEMSALES PLAYER NEXTCOM PBAND BOUGHT A B C D E F G H I J K L M N O P Q R S T U V W X Y Z " +
	"SAVESTR TSTR DITEMTYPE DA DB DC DD DE TA TB").split(" ");

function dump(cells: Iterable<Cell>): Vars {
	const out: Vars = {};
	for (const c of cells) {
		out[c.name] = c.encode() ?? []; // 全部0でも書く。省くと、初期値が0でない変数がロード時に戻ってしまう
	}
	return out;
}
const userVars = (vm: VM, global: boolean) => vm.headerDims
	.filter((d) => d.flags.has("SAVEDATA") && !d.flags.has("CHARADATA") && d.flags.has("GLOBAL") === global)
	.map((d) => vm.globalMap.get(d.name)!);
const charaDefs = (vm: VM) => [...vm.globalMap.values()].filter((c) => c.isChar &&
	(vm.headerDims.find((d) => d.name === c.name)?.flags.has("SAVEDATA") ?? true));
const dumpChara = (vm: VM, c: Character) => dump(charaDefs(vm).map((d) => c.cell(d)));
function restoreChara(vm: VM, vars: Vars): Character {
	const c = vm.newChara();
	for (const def of charaDefs(vm)) { c.cell(def).decode(vars[def.name]); }
	return c;
}

function write(vm: VM, file: string, kind: string, text: string, vars: Vars, charas?: Vars[]): void {
	const {code, version} = vm.code.csv.gamebase;
	const data: SaveFile = {format: "webera", kind, code, version, text, vars, charas};
	vm.external.setFile(file, JSON.stringify(data));
}
function read(vm: VM, file: string, kind: string): SaveFile | Check {
	const raw = vm.external.getFile(file);
	if (raw == null) { return {state: 1, text: "----"}; }
	try {
		const data = JSON.parse(raw) as SaveFile;
		if (data.format !== "webera" || data.kind !== kind) { return {state: 4, text: "対応していない形式のデータです"}; }
		const gb = vm.code.csv.gamebase;
		if (data.code !== 0 && data.code !== gb.code) { return {state: 2, text: "異なるゲームのセーブデータです"}; }
		if (data.version !== gb.version && data.version < gb.allowVersion) { return {state: 3, text: "セーブデータのバージョンが異なります"}; }
		return data;
	} catch {
		return {state: 4, text: "読み込み中にエラーが発生しました"};
	}
}

export function check(vm: VM, no: number): Check {
	const d = read(vm, gameFile(no), "game");
	return "state" in d ? d : {state: 0, text: d.text};
}
export function saveGame(vm: VM, no: number, text: string): void {
	if (no < 0) { fail("SAVEDATAの番号に負の値は使えません"); }
	const cells = [...SAVED.map((n) => vm.globalMap.get(n)!), ...userVars(vm, false)].filter((c) => c !== undefined);
	write(vm, gameFile(no), "game", text, dump(cells), vm.characterList.map((c) => dumpChara(vm, c)));
}
export function loadGame(vm: VM, no: number): void {
	const d = read(vm, gameFile(no), "game");
	if ("state" in d) { return fail(`セーブデータ${no}を読み込めません: ${d.text}`); }
	vm.resetData();
	for (const n of SAVED) { vm.globalMap.get(n)?.clear(); }
	for (const [name, v] of Object.entries(d.vars)) {
		const c = vm.globalMap.get(name);
		if (c && !c.isChar) { c.decode(v); }
	}
	vm.characterList = (d.charas ?? []).map((c) => restoreChara(vm, c));
	vm.lastLoad = {version: d.version, no, text: d.text};
}
export function saveGlobal(vm: VM): void {
	write(vm, GLOBAL, "global", "", dump([vm.globalMap.get("GLOBAL")!, vm.globalMap.get("GLOBALS")!, ...userVars(vm, true)]));
}
export function loadGlobal(vm: VM): boolean {
	const d = read(vm, GLOBAL, "global");
	if ("state" in d) { return false; }
	for (const c of [vm.globalMap.get("GLOBAL")!, vm.globalMap.get("GLOBALS")!, ...userVars(vm, true)]) { c.decode(d.vars[c.name]); }
	return true;
}
export function saveChara(vm: VM, name: string, text: string, list: number[]): void {
	write(vm, `dat/chara_${name}.dat`, "chara", text, {}, list.map((i) => dumpChara(vm, vm.chara(i, "SAVECHARA"))));
}
export function loadChara(vm: VM, name: string): boolean {
	const d = read(vm, `dat/chara_${name}.dat`, "chara");
	if ("state" in d) { return false; }
	vm.characterList.push(...(d.charas ?? []).map((c) => restoreChara(vm, c)));
	return true;
}
export function saveVar(vm: VM, name: string, text: string, list: string[]): void {
	write(vm, `dat/var_${name}.dat`, "var", text, dump(list.map((n) => vm.resolve(n)[0])));
}
export function loadVar(vm: VM, name: string): boolean {
	const d = read(vm, `dat/var_${name}.dat`, "var");
	if ("state" in d) { return false; }
	for (const [n, v] of Object.entries(d.vars)) { vm.globalMap.get(n)?.decode(v); }
	return true;
}
/** セーブデータの全変数に型と大きさを付ける。ほかの形式へ書き出すために使う */
export function describeSave(vm: VM, raw: string): SaveFile<Shaped> {
	const save = JSON.parse(raw) as SaveFile;
	const user = new Set(vm.headerDims.map((d) => d.name));
	const shape = (c: Cell, v: unknown): Shaped => {
		if (v !== null && typeof v === "object" && "dims" in v) { return v as Shaped; }
		return {type: c.type, dims: c.dims, data: Array.isArray(v) ? v : [], ...(user.has(c.name) ? {user: true} : {})};
	};
	const vars: Record<string, Shaped> = {};
	const names = new Set([...(save.kind === "game" ? SAVED : []), ...Object.keys(save.vars)]);
	for (const n of names) {
		const c = vm.globalMap.get(n);
		if (c && !c.isChar) { vars[n] = shape(c, save.vars[n]); }
	}
	const defs = charaDefs(vm);
	return {...save, vars, charas: save.charas?.map((x) => Object.fromEntries(defs.map((c) => [c.name, shape(c, x[c.name])])))};
}
export function checkFile(vm: VM, kind: "chara" | "var" | "global", name: string): Check {
	const d = read(vm, kind === "global" ? GLOBAL : `dat/${kind}_${name}.dat`, kind);
	return "state" in d ? d : {state: 0, text: d.text};
}

/** 自動セーブやSAVEGAMEの見出し文字列を作る */
export function* saveInfo(vm: VM): EraGenerator<Result | null> {
	const d = new Date(vm.external.getTime());
	vm.set("SAVEDATA_TEXT", `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} `);
	return (yield* vm.call("SAVEINFO", true)) || null;
}
export function* autoSave(vm: VM): EraGenerator<Result | null> {
	const own = yield* vm.call("SYSTEM_AUTOSAVE", true);
	if (own !== false) { return own; }
	const r = yield* saveInfo(vm);
	if (r !== null) { return r; }
	saveGame(vm, AUTO, vm.str("SAVEDATA_TEXT"));
	return null;
}

function list(vm: VM, page: number, auto: boolean): Set<number> {
	const total = vm.config.saveDataNos;
	const ok = new Set<number>();
	const range = (i: number) => vm.printer.printLine(`[${String(i * 20).padStart(2)}] セーブデータ${i * 20}～${i * 20 + 19}を表示`);
	const row = (no: number) => {
		const c = check(vm, no);
		vm.printer.printLine(`[${String(no).padStart(2)}] ${c.text}`);
		if (c.state === 0) { ok.add(no); }
	};
	for (let i = 0; i < page; ++i) { range(i); }
	for (let no = page * 20; no < Math.min(total, page * 20 + 20); ++no) { row(no); }
	for (let i = page + 1; i * 20 < total; ++i) { range(i); }
	if (auto) { row(AUTO); }
	vm.printer.printLine("[100] 戻る");
	return ok;
}
function* choose(vm: VM): EraGenerator<number> { return Number(yield* input(vm, {mode: "int", one: false})); }
function invalid(vm: VM): void { vm.printer.clear(1); vm.printer.temporary("無効な値です"); }

export function* saveScreen(vm: VM): EraGenerator {
	let page = 0;
	for (;;) {
		vm.printer.printLine("何番にセーブしますか？");
		const used = list(vm, page, false);
		let no: number;
		for (;;) {
			no = yield* choose(vm);
			if (no === 100 || (no >= 0 && no < vm.config.saveDataNos)) { break; }
			invalid(vm);
		}
		if (no === 100) { return null; }
		if (Math.floor(no / 20) !== page) { page = Math.floor(no / 20); continue; }
		if (used.has(no)) {
			vm.printer.printLine("既にデータが存在します。上書きしますか？");
			vm.printer.printC("[0] はい", false);
			vm.printer.printC("[1] いいえ", false);
			let yes: number;
			while ((yes = yield* choose(vm)) !== 0 && yes !== 1) { invalid(vm); }
			if (yes === 1) { continue; }
		}
		const r = yield* saveInfo(vm);
		if (r !== null) { return r; }
		saveGame(vm, no, vm.str("SAVEDATA_TEXT"));
		return null;
	}
}
export function* loadScreen(vm: VM, opening: boolean): EraGenerator {
	let page = 0;
	for (;;) {
		vm.printer.printLine("何番をロードしますか？");
		const used = list(vm, page, true);
		let no: number;
		for (;;) {
			no = yield* choose(vm);
			if (no === 100 || no === AUTO || (no >= 0 && no < vm.config.saveDataNos)) { break; }
			invalid(vm);
		}
		if (no === 100) { return opening ? {type: "begin", keyword: "TITLE"} : null; }
		if (no !== AUTO && Math.floor(no / 20) !== page) { page = Math.floor(no / 20); continue; }
		if (!used.has(no)) { vm.printer.printLine("データがありません"); continue; }
		loadGame(vm, no);
		return {type: "begin", keyword: "DATALOADED"};
	}
}
