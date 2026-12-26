// ZIPの展開。画面を固めないようWorkerで行う。
// fflateの非同期版は大きなファイルごとにblob:のWorkerを作るが、CSPで遮断され、失敗の通知もなく止まるので使わない。
import {unzipSync} from "fflate";
import {wanted} from "./importer";

const SAVE = /\.(sav|dat|json)$/i;

const post = (m: unknown, move: Transferable[] = []) => (self as unknown as {postMessage(m: unknown, t: Transferable[]): void}).postMessage(m, move);
self.onmessage = (e: MessageEvent<{data: Uint8Array; saves: boolean}>) => {
	try {
		const files = Object.entries(unzipSync(e.data.data, {filter: (f) => e.data.saves ? SAVE.test(f.name) : wanted(f.name)}));
		post({files}, files.map(([, v]) => v.buffer as ArrayBuffer));
	} catch (err) {
		post({error: (err as Error).message});
	}
};
