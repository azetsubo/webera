// ゲーム本体とセーブデータはすべて端末内のIndexedDBに置く。外部へは送信しない。
export type GameInfo = {id: string; title: string; added: number; played: number; files: number; bytes: number;
	/** 桁数を画面に合わせる(なければゲームの指定どおり) */
	fitColumns?: boolean;
	/** 最後にセーブを書き出した時刻 */
	exported?: number};
export type Files = Map<string, Uint8Array<ArrayBuffer>>;
/** 1件の値には大きさの上限(Chromeで約127MB)があるため、中身は1つのBlobにつなげて持つ */
type Packed = {index: [path: string, size: number][]; body: Blob};

let opened: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
	return opened ??= new Promise((resolve, reject) => {
		const r = indexedDB.open("webera", 1);
		r.onupgradeneeded = () => {
			r.result.createObjectStore("games", {keyPath: "id"});
			r.result.createObjectStore("code"); // id -> スクリプト類をまとめたPacked (以前の版ではFiles)
			r.result.createObjectStore("assets"); // [id, パス] -> 画像・音声
			r.result.createObjectStore("saves"); // [id, ファイル名] -> 文字列
		};
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => { opened = undefined; reject(r.error); };
	});
}
const wrap = <T>(r: IDBRequest<T>) => new Promise<T>((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
async function write(stores: string[], f: (t: IDBTransaction) => void): Promise<void> {
	const t = (await db()).transaction(stores, "readwrite");
	const done = new Promise<void>((ok, ng) => { t.oncomplete = () => ok(); t.onabort = t.onerror = () => ng(t.error ?? new Error("端末に保存できませんでした")); });
	f(t);
	return done;
}
const range = (id: string) => IDBKeyRange.bound([id], [id, []]);

export async function listGames(): Promise<GameInfo[]> {
	const list = await wrap<GameInfo[]>((await db()).transaction("games").objectStore("games").getAll());
	return list.sort((a, b) => (b.played || b.added) - (a.played || a.added));
}
export async function addGame(info: GameInfo, code: Files, assets: Files): Promise<void> {
	const packed: Packed = {index: [...code].map(([k, v]) => [k, v.length]), body: new Blob([...code.values()])};
	await write(["games", "code", "assets"], (t) => {
		t.objectStore("assets").delete(range(info.id));
		t.objectStore("code").put(packed, info.id);
		for (const [path, data] of assets) { t.objectStore("assets").put(new Blob([data]), [info.id, path]); }
		t.objectStore("games").put(info);
	});
}
/** 渡した項目だけを書き換える。ほかの処理が書いた項目を古い値に戻さないため */
export const updateGame = (id: string, change: Partial<GameInfo>) => write(["games"], (t) => {
	const s = t.objectStore("games");
	const r = s.get(id);
	r.onsuccess = () => { if (r.result) { s.put({...r.result, ...change}); } };
});
export const deleteGame = (id: string) => write(["games", "code", "assets", "saves"], (t) => {
	t.objectStore("games").delete(id);
	t.objectStore("code").delete(id);
	t.objectStore("assets").delete(range(id));
	t.objectStore("saves").delete(range(id));
});
export async function loadCode(id: string): Promise<Files | undefined> {
	const v = await wrap<Packed | Files | undefined>((await db()).transaction("code").objectStore("code").get(id));
	if (!v || v instanceof Map) { return v; }
	const body = new Uint8Array(await v.body.arrayBuffer());
	let at = 0;
	return new Map(v.index.map(([k, size]) => [k, body.subarray(at, at += size)]));
}
export async function loadAsset(id: string, path: string): Promise<Blob | undefined> {
	return wrap<Blob | undefined>((await db()).transaction("assets").objectStore("assets").get([id, path]));
}
export async function assetNames(id: string): Promise<string[]> {
	const keys = await wrap((await db()).transaction("assets").objectStore("assets").getAllKeys(range(id)));
	return keys.map((k) => (k as [string, string])[1]);
}
export async function loadSaves(id: string): Promise<Map<string, string>> {
	const s = (await db()).transaction("saves").objectStore("saves");
	const [keys, values] = await Promise.all([wrap(s.getAllKeys(range(id))), wrap<string[]>(s.getAll(range(id)))]);
	return new Map(keys.map((k, i) => [(k as [string, string])[1], values[i]]));
}
/** セーブデータを1件以上持つゲームのid */
export async function gamesWithSaves(): Promise<Set<string>> {
	const keys = await wrap((await db()).transaction("saves").objectStore("saves").getAllKeys());
	return new Set(keys.map((k) => (k as [string, string])[0]));
}
export const putSave = (id: string, name: string, data: string | null) => write(["saves"], (t) => {
	if (data === null) { t.objectStore("saves").delete([id, name]); } else { t.objectStore("saves").put(data, [id, name]); }
});
