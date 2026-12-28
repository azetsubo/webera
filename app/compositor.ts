import {type GraphicsOp, place, type Rect, type Size, type Source, type Sprite} from "../engine/src/index";
import {loadAsset} from "./storage";

type Shown = {canvas: HTMLCanvasElement; width: number; height: number; top: number; painted: boolean};
type Entry = {sprite: Sprite; shown: Shown[]; start: number};

const css = (argb: number) => `rgb(${argb >>> 16 & 255} ${argb >>> 8 & 255} ${argb & 255} / ${(argb >>> 24) / 255})`;
const positive = (r: Rect): Rect => ({
	x: Math.min(r.x, r.x + r.width), y: Math.min(r.y, r.y + r.height), width: Math.abs(r.width), height: Math.abs(r.height),
});
function newCanvas(width: number, height: number): HTMLCanvasElement {
	const c = document.createElement("canvas");
	c.width = width;
	c.height = height;
	return c;
}

/** GDI+のColorMatrixと同じ計算。[R G B A 1]の行ベクトルに5x5の行列を掛ける */
function recolor(d: Uint8ClampedArray, m: number[]): void {
	for (let i = 0; i < d.length; i += 4) {
		const [r, g, b, a] = [d[i], d[i + 1], d[i + 2], d[i + 3]];
		if (a === 0 && m[23] === 0) { continue; }
		for (let k = 0; k < 4; ++k) { d[i + k] = r * m[k] + g * m[5 + k] + b * m[10 + k] + a * m[15 + k] + 255 * m[20 + k]; }
	}
}

/** 幅か高さが負なら反転して描く */
function draw(ctx: CanvasRenderingContext2D, image: CanvasImageSource, src: Rect, dest: Rect, matrix?: number[]): void {
	let s = positive(src);
	const d = positive(dest);
	if (s.width === 0 || s.height === 0 || d.width === 0 || d.height === 0) { return; }
	if (matrix) {
		const c = newCanvas(s.width, s.height);
		const t = c.getContext("2d", {willReadFrequently: true})!;
		t.drawImage(image, s.x, s.y, s.width, s.height, 0, 0, s.width, s.height);
		const pixels = t.getImageData(0, 0, s.width, s.height);
		recolor(pixels.data, matrix);
		t.putImageData(pixels, 0, 0);
		image = c;
		s = {x: 0, y: 0, width: s.width, height: s.height};
	}
	const [fx, fy] = [src.width < 0 !== dest.width < 0, src.height < 0 !== dest.height < 0];
	ctx.save();
	ctx.translate(fx ? d.x + d.width : d.x, fy ? d.y + d.height : d.y);
	ctx.scale(fx ? -1 : 1, fy ? -1 : 1);
	ctx.drawImage(image, s.x, s.y, s.width, s.height, 0, 0, d.width, d.height);
	ctx.restore();
}

/**
 * エンジンから届いた描画命令を順に実行し、行の中の画像を描く。
 * 表示中の画像は元の絵とつながっていて、描き直すと表示も変わる(本家と同じ)。
 * ただし、スプライトを破棄しても表示済みの絵は残す。本家はタグの文字列に変わるが、読み返しの邪魔になるため。
 */
export class Compositor {
	private entries = new Map<number, Entry>();
	private canvases = new Map<number, HTMLCanvasElement>();
	private bitmaps = new Map<string, Promise<ImageBitmap | null>>();
	/** 画像の読み込みを待っても順序が入れ替わらないように、1列につなぐ */
	private work = Promise.resolve();
	private timer = 0;
	private busy = false;
	private disposed = false;

	public constructor(private id: string) {}
	public dispose(): void {
		this.disposed = true;
		clearInterval(this.timer);
		void this.work.then(async () => { for (const b of this.bitmaps.values()) { (await b)?.close(); } });
	}

	/** スプライトの定義は、同じ出力の中の行を組み立てる時に大きさが要るので、先に反映する */
	public define(o: GraphicsOp): void {
		if (o.op === "draw" && "path" in o.source) { void this.bitmap(o.source.path); }
		if (o.op !== "sprite" || !o.sprite) { return; }
		const e = this.entries.get(o.key);
		if (e) { e.sprite = o.sprite; } else { this.entries.set(o.key, {sprite: o.sprite, shown: [], start: performance.now()}); }
	}
	public size(key: number): Size | undefined { return this.entries.get(key)?.sprite; }
	/** 表示用のcanvasを作る。中身は次のrunで描く。大きさの単位はem */
	public show(key: number, width: number, height: number, top: number): HTMLCanvasElement {
		const canvas = newCanvas(1, 1);
		const e = this.entries.get(key)!;
		if (e.shown.length > 200) { e.shown = e.shown.filter((v) => !v.painted || v.canvas.isConnected); }
		e.shown.push({canvas, width, height, top, painted: false});
		return canvas;
	}

	public run(ops: GraphicsOp[]): void {
		this.busy = true;
		const work = this.work = this.work.then(async () => {
			const [keys, gs] = [new Set<number>(), new Set<number>()];
			for (const o of ops) {
				if (this.disposed) { return; }
				try { await this.exec(o, keys, gs); } catch (e) { console.error(e); }
			}
			for (const [key, e] of this.entries) {
				const s = e.sprite;
				await this.paint(e, keys.has(key) || (s.frames ? s.frames.length > 0 : "g" in s.source && gs.has(s.source.g)));
			}
			if (this.work === work) { this.busy = false; }
		}).catch((e: unknown) => { this.busy = false; console.error(e); });
	}

	private async exec(o: GraphicsOp, keys: Set<number>, gs: Set<number>): Promise<void> {
		if (o.op === "sprite") {
			if (o.sprite) { keys.add(o.key); return; }
			const e = this.entries.get(o.key);
			if (e) { await this.paint(e, false); this.entries.delete(o.key); }
			return;
		}
		if (o.op === "timer") {
			clearInterval(this.timer);
			if (o.ms > 0) { this.timer = window.setInterval(() => { if (!this.busy && !document.hidden) { this.run([]); } }, Math.max(10, o.ms)); }
			return;
		}
		if (o.op === "dispose") { this.canvases.delete(o.g); return; }
		gs.add(o.g);
		if (o.op === "create") { this.canvases.set(o.g, newCanvas(o.width, o.height)); return; }
		const ctx = this.canvases.get(o.g)?.getContext("2d");
		if (!ctx) { return; }
		switch (o.op) {
			case "clear": {
				const r = positive(o.rect ?? {x: 0, y: 0, width: ctx.canvas.width, height: ctx.canvas.height});
				ctx.clearRect(r.x, r.y, r.width, r.height);
				ctx.fillStyle = css(o.color);
				ctx.fillRect(r.x, r.y, r.width, r.height);
				break;
			}
			case "fill":
				if (o.rect.width > 0 && o.rect.height > 0) { ctx.fillStyle = css(o.color); ctx.fillRect(o.rect.x, o.rect.y, o.rect.width, o.rect.height); }
				break;
			case "draw": {
				const image = await this.image(o.source);
				if (image) { draw(ctx, image, o.src, o.dest, o.matrix); }
			}
		}
	}

	private async paint(e: Entry, all: boolean): Promise<void> {
		if (all) { e.shown = e.shown.filter((v) => v.canvas.isConnected); }
		const targets = e.shown.filter((v) => all || !v.painted);
		if (targets.length === 0) { return; }
		const s = e.sprite;
		const p = place(s, {x: 0, y: 0, width: s.width, height: s.height}, performance.now() - e.start);
		const image = p && await this.image(p.source);
		for (const v of targets) {
			v.painted = true;
			// 元の画像が破棄されていれば、最後に描いた絵のままにする。アニメーションの空のフレームでは消す
			if (!image) { if (!p) { v.canvas.width = 1; } continue; }
			const {x, y, width, height} = positive(p.dest);
			v.canvas.width = Math.max(1, width);
			v.canvas.height = Math.max(1, height);
			const [w, h] = [v.width / s.width, v.height / s.height];
			v.canvas.style.cssText = `left:${x * w}em;top:${v.top + y * h}em;width:${width * w}em;height:${height * h}em`;
			draw(v.canvas.getContext("2d")!, image, p.src, {...p.dest, x: p.dest.x - x, y: p.dest.y - y});
		}
	}

	private async image(s: Source): Promise<ImageBitmap | HTMLCanvasElement | null> {
		return "g" in s ? this.canvases.get(s.g) ?? null : this.bitmap(s.path);
	}
	private bitmap(path: string): Promise<ImageBitmap | null> {
		let p = this.bitmaps.get(path);
		if (!p) {
			p = loadAsset(this.id, path).then((b) => b ? createImageBitmap(b) : null).catch(() => null);
			this.bitmaps.set(path, p);
		}
		return p;
	}
}
