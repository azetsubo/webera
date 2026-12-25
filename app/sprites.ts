import {decodeText} from "./text";
import type {Files} from "./storage";

export type Sprite = {path: string; x: number; y: number; width: number; height: number};

/** resources内のCSV(名前,ファイル,x,y,幅,高さ)を読む。アニメーションは最初の1枚だけを使う */
export function parseSprites(code: Files): Map<string, Sprite> {
	const out = new Map<string, Sprite>();
	for (const [path, data] of code) {
		if (!path.startsWith("RESOURCES/") || !path.endsWith(".CSV")) { continue; }
		const dir = path.slice(0, path.lastIndexOf("/") + 1);
		for (const line of decodeText(data).split(/\r\n|\r|\n/)) {
			if (line.trim() === "" || line.trim()[0] === ";") { continue; }
			const c = line.trim().split(",").map((s) => s.trim());
			const name = c[0].toUpperCase();
			if (c.length < 2 || /^ANIME$/i.test(c[1]) || out.has(name)) { continue; }
			const n = c.slice(2, 6).map((v) => parseInt(v) || 0);
			out.set(name, {path: dir + c[1].replace(/\\/g, "/").toUpperCase(), x: n[0] ?? 0, y: n[1] ?? 0, width: Math.abs(n[2] ?? 0), height: Math.abs(n[3] ?? 0)});
		}
	}
	return out;
}
