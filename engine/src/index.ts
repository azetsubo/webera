import {defaultConfig, readConfig} from "./config";
import parseCSV, {rows} from "./csv";
import EraJSError, {type Line} from "./error";
import type Fn from "./fn";
import parseERB from "./parser/erb";
import {macros, parserOption} from "./parser/expr";
import {preprocess} from "./parser/preprocess";
import {type Dim, parseDim} from "./property";
import VM from "./vm";

export {default as EraJSError} from "./error";
export type {Config} from "./config";
export type {Output, Piece, Reply, Request, Style} from "./statement";
export type {External} from "./vm";
export {byteLen} from "./strutil";
export type {VM};
export {default as check} from "./check";

const upper = (files: Map<string, string>) => [...files].map(([k, v]) => [k.replace(/\\/g, "/").toUpperCase(), v] as const)
	.sort(([a], [b]) => compare(a, b));
/** 本家と同じく、同じフォルダのファイルを先に、サブフォルダを後に並べる */
function compare(a: string, b: string): number {
	const [x, y] = [a.split("/"), b.split("/")];
	for (let i = 0; ; ++i) {
		const [fx, fy] = [i === x.length - 1, i === y.length - 1];
		if (fx !== fy) { return fx ? -1 : 1; }
		if (x[i] !== y[i]) { return x[i] < y[i] ? -1 : 1; }
		if (fx) { return 0; }
	}
}

/**
 * ゲームのテキストファイル一式からVMを作る。
 * @param files ゲームフォルダからの相対パス -> 内容
 */
export function compile(files: Map<string, string>, onProgress?: (done: number, total: number) => void): {vm: VM; warnings: string[]} {
	const all = upper(files);
	const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
	const warnings: string[] = [];
	const config = defaultConfig();
	for (const name of ["_DEFAULT.CONFIG", "EMUERA.CONFIG", "_FIXED.CONFIG"]) {
		const f = all.find(([p]) => base(p) === name);
		if (f) { readConfig(config, f[1], ":"); }
	}
	const replace = all.find(([p]) => base(p) === "_REPLACE.CSV");
	if (replace && config.useReplace) { readConfig(config, replace[1], ","); }
	const rename = new Map<string, string>();
	const renameFile = all.find(([p]) => base(p) === "_RENAME.CSV");
	if (renameFile && config.useRename) { for (const [to, from] of rows(renameFile[1])) { if (from) { rename.set(from, to); } } }
	parserOption.ignoreTriple = config.ignoreTriple;

	// 「サブディレクトリを検索する」がNOなら、ERBとCSVの直下だけを読む
	const inside = (p: string, dir: string) => p.startsWith(dir) && (config.searchSubdirectory || !p.slice(dir.length).includes("/"));
	const csv = parseCSV(new Map(all.filter(([p]) => (inside(p, "CSV/") && /\.(CSV|ALS|ERD)$/.test(p) && !base(p).startsWith("_")) ||
		(inside(p, "ERB/") && p.endsWith(".ERD")))));
	warnings.push(...csv.warnings);

	macros.clear();
	const defined = new Set<string>();
	const headerDims: Dim[] = [];
	const warn = (l: Line, m: string) => warnings.push(`${l.file}:${l.line + 1}: ${m}\n  > ${l.text}`);
	for (const [path, text] of all.filter(([p]) => inside(p, "ERB/") && p.endsWith(".ERH"))) {
		for (const l of preprocess(path, text, defined, rename)) {
			try {
				const m = /^#[\s　]*(DEFINE|DIMS|DIM)[\s　]+(.*)$/i.exec(l.text);
				if (!m) { warn(l, "ヘッダーファイルでは使えない行です"); continue; }
				if (m[1].toUpperCase() === "DEFINE") {
					const d = /^([^\s　]+)[\s　]*(.*)$/.exec(m[2])!;
					defined.add(d[1].toUpperCase());
					if (d[2] !== "") { macros.set(d[1].toUpperCase(), d[2]); }
				} else {
					headerDims.push(parseDim(m[1].toUpperCase() === "DIMS" ? "string" : "number", m[2]));
				}
			} catch (e) { warn(l, (e as Error).message); }
		}
	}

	const fnList: Fn[] = [];
	const erb = all.filter(([p]) => inside(p, "ERB/") && p.endsWith(".ERB"));
	if (erb.length === 0) { throw new EraJSError("ERBファイルが見つかりません", undefined, []); }
	for (const [i, [path, text]] of erb.entries()) {
		for (const fn of parseERB(preprocess(path, text, defined, rename), warn)) { fnList.push(fn); }
		if (i % 50 === 0) { onProgress?.(i, erb.length); }
	}
	return {vm: new VM({csv, config, fnList, headerDims}), warnings};
}
