import {makeFrame, type Rect, type Size, type Sprite} from "../engine/src/index";
import type {Files} from "./storage";
import {decodeText} from "./text";

/** 整数として読めなければnull(「12px」なども不可) */
const int = (s: string | undefined) => s !== undefined && /^\s*[+-]?\d+\s*$/.test(s) ? Number(s) : null;
const ints = (c: string[], from: number, n: number): number[] | null => {
	const v = Array.from({length: n}, (_, i) => int(c[from + i]));
	return v.includes(null) ? null : v as number[];
};

function* rows(code: Files): Generator<{path: string; name: string; c: string[]; anime: boolean}[]> {
	for (const [file, data] of code) {
		if (!file.startsWith("RESOURCES/") || !file.endsWith(".CSV")) { continue; }
		const dir = file.slice(0, file.lastIndexOf("/") + 1);
		yield decodeText(data).split(/\r\n|\r|\n/).map((l) => l.trim()).filter((l) => l !== "" && l[0] !== ";").map((l) => l.split(","))
			.filter((c) => c.length >= 2 && c[0].trim() !== "" && c[1].trim() !== "")
			.map((c) => ({path: dir + c[1].trim().replace(/\\/g, "/").toUpperCase(), name: c[0].trim().toUpperCase(), c, anime: /^ANIME$/i.test(c[1].trim())}));
	}
}
/** 範囲の指定がなく、画像の大きさを調べる必要があるファイル */
export function unsized(code: Files): Set<string> {
	return new Set([...rows(code)].flat().filter((r) => !r.anime && !ints(r.c, 2, 4)).map((r) => r.path));
}

/**
 * resources内のCSVを読む。書式は「名前,ファイル,x,y,幅,高さ,ずれx,ずれy,表示時間,表示幅,表示高さ」。
 * 「名前,ANIME,幅,高さ」の後に同じ名前の行が続くと、アニメーションのフレームになる。
 */
export function parseSprites(code: Files, exists: (path: string) => boolean, size: (path: string) => Size | undefined): Map<string, Sprite> {
	const out = new Map<string, Sprite>();
	for (const list of rows(code)) {
		let anime = null as {name: string; sprite: Sprite} | null;
		for (const {path, name, c, anime: declare} of list) {
			let sprite: Sprite;
			if (declare) {
				const s = ints(c, 2, 2);
				if (!s || s.some((v) => v <= 0 || v > 8192)) { continue; }
				sprite = {x: 0, y: 0, width: s[0], height: s[1], frames: []};
			} else {
				if (!exists(path)) { continue; }
				const r = ints(c, 2, 4);
				const whole = r ? undefined : size(path);
				if (!r && !whole) { continue; }
				const src: Rect = r ? {x: r[0], y: r[1], width: r[2], height: r[3]} : {x: 0, y: 0, ...whole!};
				if (src.width <= 0 || src.height <= 0) { continue; }
				const [x, y] = ints(c, 6, 2) ?? [0, 0];
				const delay = int(c[8]);
				if (delay !== null && delay <= 0) { continue; }
				if (anime?.name === name) { anime.sprite.frames!.push(makeFrame(anime.sprite, {path}, src, x, y, delay ?? 1000)); continue; }
				const [width, height] = (ints(c, 9, 2) ?? [src.width, src.height]).map(Math.abs);
				if (width === 0 || height === 0) { continue; }
				sprite = {x, y, width, height, source: {path}, src};
			}
			anime = declare ? {name, sprite} : null;
			if (!out.has(name)) { out.set(name, sprite); }
		}
	}
	return out;
}

/** 画像の先頭から大きさを読む。分からない形式ならnull(JPEGなどは展開して調べる) */
export function imageSize(b: Uint8Array): Size | null {
	if (b.length < 30) { return null; }
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const tag = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
	if (tag(1, 3) === "PNG" && tag(12, 4) === "IHDR") { return {width: v.getUint32(16), height: v.getUint32(20)}; }
	if (tag(0, 3) === "GIF") { return {width: v.getUint16(6, true), height: v.getUint16(8, true)}; }
	if (tag(0, 2) === "BM" && v.getUint32(14, true) >= 40) { return {width: v.getInt32(18, true), height: Math.abs(v.getInt32(22, true))}; }
	if (tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP") {
		const u24 = (i: number) => v.getUint16(i, true) | b[i + 2] << 16;
		switch (tag(12, 4)) {
			case "VP8 ": return {width: v.getUint16(26, true) & 0x3FFF, height: v.getUint16(28, true) & 0x3FFF};
			case "VP8L": { const n = v.getUint32(21, true); return {width: (n & 0x3FFF) + 1, height: (n >>> 14 & 0x3FFF) + 1}; }
			case "VP8X": return {width: u24(24) + 1, height: u24(27) + 1};
		}
	}
	return null;
}
