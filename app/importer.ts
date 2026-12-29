import {addGame, type Files, type GameInfo} from "./storage";
import {decodeText} from "./text";

const CODE = /\.(erb|erh|erd|csv|als|config|txt|json|xml)$/i;
const ASSET = /\.(png|jpe?g|gif|bmp|webp|mp3|ogg|wav|m4a|aac|opus|flac)$/i;
export const wanted = (name: string) => CODE.test(name) || ASSET.test(name);

/** 古いツールで作られたZIPは、ファイル名がShift_JISのまま入っている */
function fixName(name: string): string {
	if (!/[\x80-\xff]/.test(name) || /[^\x00-\xff]/.test(name)) { return name; }
	return decodeText(Uint8Array.from(name, (c) => c.charCodeAt(0)));
}

/** savesがtrueなら、ゲームではなくセーブデータを取り出す */
export async function fromZip(file: File, saves = false): Promise<Files> {
	const data = new Uint8Array(await file.arrayBuffer());
	if (data[0] !== 0x50 || data[1] !== 0x4B) {
		throw new Error("ZIPファイルではありません。7zやrarの場合は、展開してからZIPに圧縮し直してください。");
	}
	const worker = new Worker("unzip.js", {type: "module"});
	try {
		const files = await new Promise<[string, Uint8Array<ArrayBuffer>][]>((ok, ng) => {
			worker.onmessage = (e: MessageEvent<{files?: [string, Uint8Array<ArrayBuffer>][]; error?: string}>) => {
				if (e.data.files) { ok(e.data.files); } else { ng(new Error(`ZIPを展開できません: ${e.data.error}`)); }
			};
			worker.onerror = (e) => ng(new Error(`ZIPを展開できません: ${e.message || "展開処理を開始できませんでした"}`));
			worker.onmessageerror = () => ng(new Error("ZIPを展開できません: 展開結果を受け取れませんでした"));
			worker.postMessage({data, saves}, [data.buffer]);
		});
		return new Map(files.map(([k, v]) => [fixName(k), v]));
	} finally {
		worker.terminate();
	}
}
export async function fromFolder(list: FileList): Promise<Files> {
	const out: Files = new Map();
	for (const f of list) {
		if (wanted(f.name)) { out.set(f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer())); }
	}
	return out;
}

/**
 * ERBフォルダを持つ場所をゲームの最上位とみなし、そこからの相対パスにそろえる。
 * 途中の階層にerbという名前のフォルダがあっても間違えないよう、CSVフォルダや設定ファイルが並ぶ場所を優先する。
 */
export function locate(files: Files): Files {
	const count = new Map<string, number>();
	const norm = [...files].map(([k, v]) => [k.replace(/\\/g, "/").replace(/^(\.?\/)+/, ""), v] as const);
	const upper = norm.map(([k]) => k.toUpperCase());
	for (const k of upper) {
		if (!k.endsWith(".ERB")) { continue; }
		for (const m of k.matchAll(/(?<=^|\/)ERB\//g)) { const root = k.slice(0, m.index); count.set(root, (count.get(root) ?? 0) + 1); }
	}
	const marked = new Set<string>();
	for (const k of upper) {
		const m = /^(.*\/)?EMUERA\.CONFIG$/.exec(k);
		if (m) { marked.add(m[1] ?? ""); }
		for (const c of k.matchAll(/(?<=^|\/)CSV\//g)) { marked.add(k.slice(0, c.index)); }
	}
	const root = [...count].sort(([p, n], [q, m]) => Number(marked.has(q)) - Number(marked.has(p)) || m - n || p.length - q.length)[0]?.[0];
	if (root === undefined) { throw new Error("ERBフォルダが見つかりません。Emuera用ゲームのフォルダ(CSVとERBを含む)を選んでください。"); }
	const out: Files = new Map();
	for (const [i, [, v]] of norm.entries()) {
		if (upper[i].startsWith(root)) { out.set(upper[i].slice(root.length), v); }
	}
	// 設定ファイルだけ別の階層に1つある時は、それを使う
	const configs = upper.flatMap((k, i) => /(^|\/)EMUERA\.CONFIG$/.test(k) ? [norm[i][1]] : []);
	if (!out.has("EMUERA.CONFIG") && configs.length === 1) { out.set("EMUERA.CONFIG", configs[0]); }
	return out;
}

export async function install(files: Files, fallback: string, replace?: GameInfo): Promise<GameInfo> {
	const game = locate(files);
	const code: Files = new Map();
	const assets: Files = new Map();
	let bytes = 0;
	for (const [k, v] of game) { (CODE.test(k) ? code : assets).set(k, v); bytes += v.length; }
	const gb = game.get("CSV/GAMEBASE.CSV");
	const title = (gb && /^\s*(?:タイトル|title)\s*,([^,\r\n]*)/im.exec(decodeText(gb))?.[1].trim()) || fallback;
	const info: GameInfo = {
		id: replace?.id ?? [...crypto.getRandomValues(new Uint8Array(16))].map((v) => v.toString(16).padStart(2, "0")).join(""), title, added: Date.now(), played: replace?.played ?? 0, files: game.size, bytes, fitColumns: replace?.fitColumns, exported: replace?.exported,
	};
	await addGame(info, code, assets);
	return info;
}
