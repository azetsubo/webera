// dist/web を配信する。既定ではこのPCからだけ開ける。--lan を付けると同じネットワークの端末にも見せる
import {createReadStream, existsSync, statSync} from "node:fs";
import {createServer} from "node:http";
import {networkInterfaces} from "node:os";
import {extname, join, resolve, sep} from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../dist/web", import.meta.url)));
const PORT = Number(process.env.PORT) || 8270;
const LAN = process.argv.includes("--lan");
const TYPE = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
	".png": "image/png", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8", ".zip": "application/zip",
};
if (!existsSync(ROOT)) { console.error("先に npm run build を実行してください"); process.exit(1); }
const server = createServer((req, res) => {
	let path;
	try { path = resolve(join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname))); } catch { res.writeHead(400).end(); return; }
	if (path === ROOT) { path = join(ROOT, "index.html"); }
	if (!path.startsWith(ROOT + sep) || !existsSync(path) || !statSync(path).isFile()) { res.writeHead(404).end("not found"); return; }
	res.writeHead(200, {"Content-Type": TYPE[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-cache"});
	createReadStream(path).pipe(res);
});
server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `ポート${PORT}は使用中です。既に起動していれば http://localhost:${PORT}/ を開いてください` : e.message); process.exit(1); });
server.listen(PORT, LAN ? "0.0.0.0" : "127.0.0.1", () => {
	console.log(`webera: http://localhost:${PORT}/`);
	if (LAN) {
		for (const a of Object.values(networkInterfaces()).flat()) { if (a.family === "IPv4" && !a.internal) { console.log(`同じWi-Fiの端末から: http://${a.address}:${PORT}/ (HTTPSではないため、オフライン起動はできません)`); } }
	}
});
