import {zipSync} from "fflate";
import {compile, describeSave, EraJSError, type Output, type Reply, type Request, type Size} from "../engine/src/index";
import {writeSave} from "./emuerasave";
import {imageSize, parseSprites, unsized} from "./sprites";
import {assetNames, type Files, loadAsset, loadCode, loadSaves, putSave} from "./storage";
import {decodeText} from "./text";

export type Settings = {columns: number; fontSize: number; lineHeight: number; fontName: string; foreColor: string; focusColor: string; maxLog: number};
export type FromWorker =
	| {type: "progress"; text: string}
	| {type: "ready"; settings: Settings; warnings: string[]}
	| {type: "output"; out: Output[]}
	| {type: "request"; request: Request}
	/** タイトルに戻る処理を始めた。これより前の出力や要求は古い */
	| {type: "title"}
	| {type: "end"; restart: boolean}
	| {type: "savefailed"; message: string}
	| {type: "exported"; zip: Uint8Array<ArrayBuffer>; count: number}
	| {type: "error"; message: string};
export type ToWorker = {type: "start"; id: string} | {type: "export"; id: string} | {type: "reply"; reply: Reply} | {type: "title"}
	/** 桁数を変える。nullはゲームの指定どおり */
	| {type: "columns"; columns: number | null}
	/** readyを受けて画面の準備ができた。ゲームを始める */
	| {type: "begin"};

const post = (m: FromWorker) => self.postMessage(m);
let gen: Generator<Request, {restart: boolean}, Reply> | undefined;
let vm: ReturnType<typeof compile>["vm"];

function step(reply: Reply): void {
	try {
		const r = gen!.next(reply);
		post(r.done ? {type: "end", restart: r.value.restart} : {type: "request", request: r.value});
	} catch (e) {
		post({type: "error", message: e instanceof EraJSError ? e.describe() : String((e as Error).stack ?? e)});
	}
}

/** 画像の大きさを調べる。読めないものは結果に入れない */
async function measure(id: string, paths: Iterable<string>): Promise<Map<string, Size>> {
	const out = new Map<string, Size>();
	await Promise.all([...paths].map(async (path) => {
		try {
			const blob = (await loadAsset(id, path))!;
			let size = imageSize(new Uint8Array(await blob.slice(0, 64).arrayBuffer()));
			if (!size) {
				const b = await createImageBitmap(blob);
				size = {width: b.width, height: b.height};
				b.close();
			}
			out.set(path, size);
		} catch { /* 壊れた画像は、無いものとして扱う */ }
	}));
	return out;
}

function scripts(code: Files): Map<string, string> {
	const text = new Map<string, string>();
	for (const [k, v] of code) { if (/^(ERB|CSV)\/|^[^/]+\.CONFIG$/.test(k)) { text.set(k, decodeText(v)); } }
	return text;
}

/** セーブデータを本家の.savにして、ゲームのフォルダに重ねられる形のZIPにまとめる */
async function exportSaves(id: string): Promise<void> {
	const code = await loadCode(id);
	if (!code) { throw new Error("ゲームのデータが見つかりません"); }
	const {vm} = compile(scripts(code));
	vm.init(); // 変数の型と大きさを知るため
	const out: Record<string, Uint8Array> = {};
	for (const [name, raw] of await loadSaves(id)) { out[name.includes("/") ? name : "sav/" + name] = writeSave(describeSave(vm, raw)); }
	const zip = zipSync(out) as Uint8Array<ArrayBuffer>;
	post({type: "exported", zip, count: Object.keys(out).length});
}

async function start(id: string): Promise<void> {
	post({type: "progress", text: "ファイルを読み込んでいます…"});
	const code: Files | undefined = await loadCode(id);
	if (!code) { throw new Error("ゲームのデータが見つかりません"); }
	const saves = await loadSaves(id);
	const assets = new Set(await assetNames(id));
	const text = scripts(code);
	const need = unsized(code);
	// 実行中は大きさを調べに行けないので、使うゲームでは先に全部調べておく
	if ([...text].some(([k, t]) => k.startsWith("ERB/") && /GCREATEFROMFILE/i.test(t))) {
		for (const p of assets) { if (/\.(png|jpe?g|gif|bmp|webp)$/i.test(p)) { need.add(p); } }
	}
	const sizes = await measure(id, [...need].filter((p) => assets.has(p)));
	const sprites = parseSprites(code, (p) => assets.has(p), (p) => sizes.get(p));
	const compiled = compile(text, (done, total) => post({type: "progress", text: `スクリプトを解析しています… ${done}/${total}`}));
	vm = compiled.vm;
	const c = vm.config;
	const upper = (p: string) => p.replace(/\\/g, "/").toUpperCase();
	gen = vm.start({
		getFile: (n) => saves.get(n),
		listFiles: () => saves.keys(),
		setFile: (n, d) => {
			if (d === null) { saves.delete(n); } else { saves.set(n, d); }
			putSave(id, n, d).catch((e: unknown) => post({type: "savefailed", message: String(e)}));
		},
		getTime: () => Date.now(),
		emit: (out) => post({type: "output", out}),
		sprites,
		imageSize: (p) => sizes.get(p),
		exists: (p) => assets.has(upper(p)) || code.has(upper(p)),
		gameText: (p) => { const d = code.get(upper(p)); return d && decodeText(d); },
	});
	post({
		type: "ready", warnings: compiled.warnings,
		settings: {
			columns: vm.columns, fontSize: c.fontSize, lineHeight: c.lineHeight, fontName: c.fontName,
			foreColor: c.foreColor, focusColor: c.focusColor, maxLog: c.maxLog,
		},
	});
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
	const m = e.data;
	if (m.type === "reply") { step(m.reply); return; }
	if (m.type === "title") { post({type: "title"}); gen = vm.toTitle(); step(null); return; }
	if (m.type === "columns") { vm.setColumns(m.columns); return; }
	if (m.type === "begin") { step(null); return; }
	(m.type === "export" ? exportSaves(m.id) : start(m.id)).catch((err: unknown) => post({type: "error", message: err instanceof EraJSError ? err.describe() : String((err as Error).message ?? err)}));
};
