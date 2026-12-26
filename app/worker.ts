import {zipSync} from "fflate";
import {compile, describeSave, EraJSError, type Output, type Reply, type Request} from "../engine/src/index";
import {writeSave} from "./emuerasave";
import {parseSprites, type Sprite} from "./sprites";
import {assetNames, type Files, loadAsset, loadCode, loadSaves, putSave} from "./storage";
import {decodeText} from "./text";

export type Settings = {columns: number; fontSize: number; lineHeight: number; fontName: string; foreColor: string; focusColor: string; maxLog: number};
export type FromWorker =
	| {type: "progress"; text: string}
	| {type: "ready"; settings: Settings; sprites: Map<string, Sprite>; warnings: string[]}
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

async function measure(id: string, sprites: Map<string, Sprite>, assets: Set<string>): Promise<void> {
	const size = new Map<string, Promise<{width: number; height: number} | null>>();
	await Promise.all([...sprites].map(async ([name, s]) => {
		if (!assets.has(s.path)) { sprites.delete(name); return; }
		if (s.width > 0 && s.height > 0) { return; }
		if (!size.has(s.path)) {
			size.set(s.path, (async () => {
				try {
					const b = await createImageBitmap((await loadAsset(id, s.path))!);
					const r = {width: b.width, height: b.height};
					b.close();
					return r;
				} catch { return null; }
			})());
		}
		const r = await size.get(s.path)!;
		if (r) { s.width = r.width - s.x; s.height = r.height - s.y; } else { sprites.delete(name); }
	}));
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
	const sprites = parseSprites(code);
	await measure(id, sprites, assets);
	const compiled = compile(scripts(code), (done, total) => post({type: "progress", text: `スクリプトを解析しています… ${done}/${total}`}));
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
		sprite: (n) => sprites.get(n.toUpperCase()),
		exists: (p) => assets.has(upper(p)) || code.has(upper(p)),
		gameText: (p) => { const d = code.get(upper(p)); return d && decodeText(d); },
	});
	post({
		type: "ready", sprites, warnings: compiled.warnings,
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
