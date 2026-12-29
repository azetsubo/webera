// ZIPの展開。画面を固めないようWorkerで行う。
// fflateの非同期版は大きなファイルごとにblob:のWorkerを作るが、CSPで遮断され、失敗の通知もなく止まるので使わない。
import {unzipSync} from "fflate";
import {pickSaves} from "./emuerasave";
import {wanted} from "./importer";

const post = (m: unknown, move: Transferable[] = []) => (self as unknown as {postMessage(m: unknown, t: Transferable[]): void}).postMessage(m, move);
self.onmessage = (e: MessageEvent<{data: Uint8Array; saves: boolean}>) => {
	try {
		let files: [string, Uint8Array][];
		if (e.data.saves) {
			const names: [string, string][] = [];
			unzipSync(e.data.data, {filter: (f) => { names.push([f.name, f.name]); return false; }});
			const picked = pickSaves(names);
			const use = new Set(picked.values());
			const data = unzipSync(e.data.data, {filter: (f) => use.has(f.name)});
			files = [...picked].map(([k, n]) => [k, data[n]]);
		} else {
			files = Object.entries(unzipSync(e.data.data, {filter: (f) => wanted(f.name)}));
		}
		post({files}, files.map(([, v]) => v.buffer as ArrayBuffer));
	} catch (err) {
		post({error: (err as Error).message});
	}
};
