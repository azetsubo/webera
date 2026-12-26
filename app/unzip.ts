// ZIPの展開。画面を固めないようWorkerで行う。
// fflateの非同期版は大きなファイルごとにblob:のWorkerを作るが、CSPで遮断され、失敗の通知もなく止まるので使わない。
import {unzipSync} from "fflate";
import {wanted} from "./importer";

const post = (m: unknown, move: Transferable[] = []) => (self as unknown as {postMessage(m: unknown, t: Transferable[]): void}).postMessage(m, move);
self.onmessage = (e: MessageEvent<Uint8Array>) => {
	try {
		const files = Object.entries(unzipSync(e.data, {filter: (f) => wanted(f.name)}));
		post({files}, files.map(([, v]) => v.buffer as ArrayBuffer));
	} catch (err) {
		post({error: (err as Error).message});
	}
};
