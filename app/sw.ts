// 本体のファイルを保存しておき、オフラインでも起動できるようにする
declare const VERSION: string;
declare const ASSETS: string[];
const sw = self as unknown as ServiceWorkerGlobalScope;
const NAME = "webera-" + VERSION;

sw.addEventListener("install", (e) => {
	e.waitUntil(caches.open(NAME).then((c) => c.addAll(ASSETS.map((a) => new Request(a, {cache: "reload"})))).then(() => sw.skipWaiting()));
});
sw.addEventListener("activate", (e) => {
	e.waitUntil((async () => {
		for (const k of await caches.keys()) { if (k.startsWith("webera-") && k !== NAME) { await caches.delete(k); } }
		await sw.clients.claim();
	})());
});
sw.addEventListener("fetch", (e) => {
	if (e.request.method !== "GET" || new URL(e.request.url).origin !== sw.location.origin) { return; }
	e.respondWith(caches.open(NAME).then(async (c) => (await c.match(e.request, {ignoreSearch: true})) ?? fetch(e.request)));
});
