import {fail} from "../error";
import type {Leaf} from "../value";
import type VM from "../vm";
import type {Args} from "./methods";

type Column = {name: string; type: number; nullable: boolean; def: Leaf | null};
type Row = {id: bigint; cells: Map<string, Leaf>};
/** 表データ(EM拡張)。列名は大文字小文字を区別しない。id列は自動で付き、書き換えられない */
export class DataTable {
	public columns = new Map<string, Column>([["id", {name: "id", type: 4, nullable: false, def: null}]]);
	public rows: Row[] = [];
}

/** 番号は本家と同じく1から */
const TYPES = ["int8", "int16", "int32", "int64", "string"];
const STRING = 5;
const BITS = [0, 8, 16, 32, 64];
let lastId = 0n;

const table = (vm: VM, a: Args) => vm.tables.get(a.str(0));
function convert(c: Column, v: Leaf): Leaf {
	if (typeof v === "string") { return v; }
	const top = 1n << BigInt(BITS[c.type] - 1);
	return v < -top ? -top : v >= top ? top - 1n : v;
}
const matches = (c: Column, v: Leaf) => (typeof v === "string") === (c.type === STRING);
function put(name: string, t: DataTable, row: Row, col: string, v: Leaf | undefined): void {
	const key = col.toLowerCase();
	if (key === "id") { fail(`${name}: id列は変更できません`); }
	const c = t.columns.get(key) ?? fail(`${name}: 列"${col}"がありません`);
	if (v === undefined) {
		if (!c.nullable) { fail(`${name}: 列"${col}"は空にできません`); }
		row.cells.delete(key);
		return;
	}
	if (!matches(c, v)) { fail(`${name}: 列"${col}"と値の型が一致しません`); }
	row.cells.set(key, convert(c, v));
}
/** 列名と値の組、または列名の配列・値の配列・個数を行に書き込む */
function putAll(name: string, a: Args, from: number, t: DataTable, row: Row): number {
	if (a.n === from + 3) {
		const [names, values] = [a.arr(from), a.arr(from + 1)];
		const n = Math.max(0, Math.min(a.num(from + 2), names.length, values.length));
		for (let i = 0; i < n; ++i) { put(name, t, row, String(names.get(i)), values.get(i)); }
		return n;
	}
	let n = 0;
	for (let i = from; i < a.n; i += 2, ++n) { put(name, t, row, a.str(i), a.has(i + 1) ? a.val(i + 1) : undefined); }
	return n;
}
const find = (t: DataTable, i: bigint, asId: boolean): Row | undefined => asId ? t.rows.find((r) => r.id === i) : t.rows[Number(i)];
/** 行か列がなければundefined、値が空ならnull */
function cell(a: Args, t: DataTable): Leaf | null | undefined {
	const row = find(t, a.int(1), a.int(3, 0n) !== 0n);
	const key = a.str(2).toLowerCase();
	if (!row || !t.columns.has(key)) { return undefined; }
	return key === "id" ? row.id : row.cells.get(key) ?? null;
}

export const tableMethods: Record<string, (vm: VM, a: Args) => Leaf> = {
	DT_CREATE: (vm, a) => { if (table(vm, a)) { return 0n; } vm.tables.set(a.str(0), new DataTable()); return 1n; },
	DT_EXIST: (vm, a) => table(vm, a) ? 1n : 0n,
	DT_RELEASE: (vm, a) => { vm.tables.delete(a.str(0)); return 1n; },
	DT_CLEAR: (vm, a) => { const t = table(vm, a); if (!t) { return -1n; } t.rows = []; return 1n; },
	DT_COLUMN_ADD: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		const name = a.str(1);
		if (t.columns.has(name.toLowerCase())) { return 0n; }
		let type = STRING;
		if (a.has(2)) {
			const v = a.val(2);
			type = typeof v === "string" ? TYPES.indexOf(v) + 1 : Number(v);
			if (!(type >= 1 && type <= TYPES.length)) { fail(`DT_COLUMN_ADD: 列の型"${v}"には対応していません`); }
		}
		t.columns.set(name.toLowerCase(), {name, type, nullable: a.int(3, 1n) !== 0n, def: null});
		return 1n;
	},
	DT_COLUMN_EXIST: (vm, a) => { const t = table(vm, a); return t ? BigInt(t.columns.get(a.str(1).toLowerCase())?.type ?? 0) : -1n; },
	DT_COLUMN_REMOVE: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		const key = a.str(1).toLowerCase();
		if (key === "id" || !t.columns.delete(key)) { return 0n; }
		for (const r of t.rows) { r.cells.delete(key); }
		return 1n;
	},
	DT_COLUMN_LENGTH: (vm, a) => BigInt(table(vm, a)?.columns.size ?? -1),
	DT_COLUMN_NAMES: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		const dest = a.has(1) ? a.arr(1) : null;
		[...t.columns.values()].forEach((c, i) => { if (dest) { dest.set(i, c.name); } else { vm.set("RESULTS", c.name, i); } });
		return BigInt(t.columns.size);
	},
	DT_ROW_ADD: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		// 本家と同じく、時刻をもとにした重ならない番号を付ける
		const now = BigInt(Math.floor(vm.external.getTime())) * 10000n;
		const row: Row = {id: lastId = now > lastId ? now : lastId + 1n, cells: new Map()};
		for (const [k, c] of t.columns) { if (c.def !== null) { row.cells.set(k, c.def); } }
		putAll("DT_ROW_ADD", a, 1, t, row);
		for (const [k, c] of t.columns) { if (k !== "id" && !c.nullable && !row.cells.has(k)) { fail(`DT_ROW_ADD: 列"${c.name}"は空にできません`); } }
		t.rows.push(row);
		return row.id;
	},
	DT_ROW_SET: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		const row = find(t, a.int(1), true);
		return row ? BigInt(putAll("DT_ROW_SET", a, 2, t, row)) : -2n;
	},
	DT_ROW_REMOVE: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		const ids = new Set<Leaf>();
		if (a.n >= 3) {
			const list = a.arr(1);
			for (let i = 0; i < Math.min(a.num(2), list.length); ++i) { ids.add(list.get(i)); }
		} else { ids.add(a.int(1)); }
		const before = t.rows.length;
		t.rows = t.rows.filter((r) => !ids.has(r.id));
		return BigInt(before - t.rows.length);
	},
	DT_ROW_LENGTH: (vm, a) => BigInt(table(vm, a)?.rows.length ?? -1),
	DT_CELL_GET: (vm, a) => {
		const t = table(vm, a);
		const v = t && cell(a, t);
		if (typeof v !== "string") { return v ?? 0n; }
		return /^\s*[+-]?\d+\s*$/.test(v) ? BigInt.asIntN(64, BigInt(v.trim().replace(/^\+/, ""))) : fail(`DT_CELL_GET: "${v}"は数値ではありません`);
	},
	DT_CELL_GETS: (vm, a) => { const t = table(vm, a); return String((t && cell(a, t)) ?? ""); },
	DT_CELL_ISNULL: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		const v = cell(a, t);
		return v === undefined ? -2n : v === null ? 1n : 0n;
	},
	DT_CELL_SET: (vm, a) => {
		const t = table(vm, a);
		if (!t) { return -1n; }
		const key = a.str(2).toLowerCase();
		if (key === "id") { return 0n; }
		const row = find(t, a.int(1), a.int(4, 0n) !== 0n);
		const c = t.columns.get(key);
		if (!row || !c) { return -3n; }
		const v = a.has(3) ? a.val(3) : undefined;
		if (v !== undefined && !matches(c, v)) { return -2n; }
		put("DT_CELL_SET", t, row, key, v);
		return 1n;
	},
};

/** DT_COLUMN_OPTIONS 表, 列, DEFAULT, 値 … */
export function columnOptions(vm: VM, a: Args): void {
	const t = table(vm, a);
	if (!t) { vm.setResult(-1n); return; }
	const c = t.columns.get(a.str(1).toLowerCase());
	if (!c) { vm.setResult(0n); return; }
	for (let i = 2; i < a.n; i += 2) {
		if (a.keyword(i) !== "DEFAULT") { fail(`DT_COLUMN_OPTIONS: ${a.keyword(i)}には対応していません`); }
		const v = a.val(i + 1);
		if (!matches(c, v)) { fail(`DT_COLUMN_OPTIONS: 列"${c.name}"と値の型が一致しません`); }
		c.def = convert(c, v);
	}
}
