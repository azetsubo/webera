// 新しい版が入った時に、古い画面と新しいエンジンが混ざらないようにする。
// Service Workerが入れ替わると、次に作るWorkerは新しい版になる。画面だけ古いままだと、やり取りが食い違って動かない。
let pending = false;
let busy = 0;

/** 取り込みや書き出しの間は、終わるまで読み込み直しを待たせる */
export async function during<T>(f: () => Promise<T>): Promise<T> {
	++busy;
	try { return await f(); } finally { --busy; refresh(); }
}
/** 新しい版が入っていれば読み込み直す。ゲーム中は、一覧に戻るか起動し直す時に呼ぶ */
export function refresh(): boolean {
	if (!pending || busy > 0) { return false; }
	location.reload();
	return true;
}
export function watch(idle: () => boolean): void {
	const sw = navigator.serviceWorker as ServiceWorkerContainer | undefined;
	if (!sw) { return; }
	// 初めて開いた時の登録では、画面も同じ版なので何もしない
	let had = sw.controller !== null;
	sw.addEventListener("controllerchange", () => {
		if (had) { pending = true; if (idle()) { refresh(); } }
		had = true;
	});
}
