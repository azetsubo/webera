import {type Config, defaultConfig, readConfig} from "./config";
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
export {makeFrame, place, type GraphicsOp, type Rect, type Size, type Source, type Sprite} from "./statement/graphics";
export {byteLen} from "./strutil";
export type {VM};
export {default as check} from "./check";
export {describeSave, type SaveFile} from "./save";
export type {Shaped} from "./value";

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

/** ERB直下にある、名前に#を含むフォルダのファイル */
const SHARP = /^ERB\/[^/]*#[^/]*\/[^/]*$/;
const functionNames = (text: string) => [...text.matchAll(/^[ \t　]*@[ \t　]*([^\s　(,;]+)/gm)].map((m) => m[1].toUpperCase());

/**
 * 「サブディレクトリを検索する」がYESでなくても、サブフォルダを読むべきならその理由を返す。
 * 本家は指定がなければNOだが、配布物に設定ファイルが欠けていても、ブラウザ版には設定画面がないので補う。
 */
function needSubdirectory(all: Array<readonly [string, string]>, config: Config): string | null {
	const erb = all.filter(([p]) => p.startsWith("ERB/") && p.endsWith(".ERB"));
	const isTop = (p: string) => !p.slice(4).includes("/") || SHARP.test(p);
	const sub = erb.filter(([p]) => !isTop(p));
	if (config.searchSubdirectory || sub.length === 0) { return null; }
	const done = `ため、サブフォルダのERB ${sub.length}ファイルも読み込みました`;
	if (!config.given.has("searchSubdirectory")) {
		return `設定「サブディレクトリを検索する」の指定がない${done}` + (all.some(([p]) => p === "EMUERA.CONFIG") ? "" : "(ERBフォルダと同じ場所にemuera.configがありません)");
	}
	// NOと指定されていても、直下のファイルがサブフォルダにしかない関数を使っていれば、読まないと動かない
	const only = new Set(sub.flatMap(([, t]) => functionNames(t)));
	const top = erb.filter(([p]) => isTop(p));
	for (const [, t] of top) { for (const n of functionNames(t)) { only.delete(n); } }
	for (const [p, t] of top) {
		const code = t.replace(/^[ \t　]*;.*$/gm, "");
		for (const m of code.matchAll(/\b(?:CALLF?|JUMP)[ \t　]+([^\s　(,;]+)|([^\s　+\-*/%=!<>|&^~?#(){}\[\].,:$\\'"@;]+)\(/gi)) {
			const name = (m[1] ?? m[2]).toUpperCase();
			if (only.has(name)) { return `設定「サブディレクトリを検索する」はNOですが、${p}がサブフォルダの関数${name}を使っている${done}`; }
		}
	}
	return null;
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
	for (const names of [["_DEFAULT.CONFIG", "DEFAULT.CONFIG"], ["EMUERA.CONFIG"], ["_FIXED.CONFIG", "FIXED.CONFIG"]]) {
		const f = names.map((n) => all.find(([p]) => base(p) === n)).find((x) => x);
		if (f) { readConfig(config, f[1], ":"); }
	}
	// 設定が効かない時に原因が分かるよう、読めていなければ知らせる
	const conf = all.find(([p]) => p === "EMUERA.CONFIG");
	if (conf && conf[1].trim() !== "" && config.given.size === 0) {
		warnings.push(`emuera.configはありますが、知っている設定が1つもありません。先頭: ${conf[1].slice(0, 80).replace(/\s+/g, " ")}`);
	}
	const replace = all.find(([p]) => base(p) === "_REPLACE.CSV");
	if (replace && config.useReplace) { readConfig(config, replace[1], ","); }
	const rename = new Map<string, string>();
	const renameFile = all.find(([p]) => base(p) === "_RENAME.CSV");
	// 本家は「_Rename.csvを利用する」がYESの時だけ使うが、使わないと[[名前]]の行は必ずエラーになるので、表があれば使う
	if (renameFile) {
		for (const [to, from] of rows(renameFile[1])) { if (from) { rename.set(from, to); } }
		if (!config.useRename && all.some(([p, t]) => /^ERB\/.*\.ER[BH]$/.test(p) && [...t.matchAll(/\[\[([^\]]+)\]\]/g)].some((m) => rename.has(m[1].trim())))) {
			warnings.push("設定「_Rename.csvを利用する」はYESではありませんが、スクリプトが[[名前]]の置き換えを使っているため利用しました");
		}
	}
	parserOption.noRename = renameFile ? "_Rename.csvに載っていません" : "CSVフォルダに_Rename.csvがありません";
	parserOption.ignoreTriple = config.ignoreTriple;

	const notice = needSubdirectory(all, config);
	if (notice) { config.searchSubdirectory = true; warnings.push(notice); }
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
	// 名前に#を含むフォルダは先に読む。ERB直下のものは「サブディレクトリを検索する」がNOでも読む
	const early = (p: string) => p.slice(0, p.lastIndexOf("/")).includes("#");
	const inERB = all.filter(([p]) => p.startsWith("ERB/") && p.endsWith(".ERB"));
	const loaded = inERB.filter(([p]) => inside(p, "ERB/") || SHARP.test(p));
	const erb = [...loaded.filter(([p]) => early(p)), ...loaded.filter(([p]) => !early(p))];
	/** 定義はあるのに使えない関数と、その理由 */
	const unusable = new Map<string, string>();
	if (loaded.length < inERB.length) {
		for (const [path, text] of inERB.filter((f) => !loaded.includes(f))) {
			for (const name of functionNames(text)) {
				unusable.set(name, `${path}にありますが、設定「サブディレクトリを検索する」がYESでないため読み込まれていません`);
			}
		}
		warnings.push(`「サブディレクトリを検索する」がYESでないため、サブフォルダのERB ${inERB.length - loaded.length}ファイルを読み込みませんでした`);
	}
	const warnERB = (l: Line, m: string) => {
		warn(l, m);
		const name = /^@([^\s　(,;]+)/.exec(l.text)?.[1].toUpperCase();
		if (name) { unusable.set(name, `${l.file}:${l.line + 1}の定義を読めませんでした。${m}`); }
	};
	if (erb.length === 0) { throw new EraJSError("ERBファイルが見つかりません", undefined, []); }
	for (const [i, [path, text]] of erb.entries()) {
		for (const fn of parseERB(preprocess(path, text, defined, rename), warnERB)) { fnList.push(fn); }
		if (i % 50 === 0) { onProgress?.(i, erb.length); }
	}
	return {vm: new VM({csv, config, fnList, headerDims, unusable}), warnings};
}
