import {fail} from "../error";
import type VM from "../vm";
import type {Args} from "./methods";

export type Size = {width: number; height: number};
/** 幅と高さは負もあり得る(反転) */
export type Rect = Size & {x: number; y: number};
/** 画像の出どころ。ゲームのフォルダのファイルか、GCREATEで作った画像 */
export type Source = {path: string} | {g: number};
export type Frame = {source: Source | null; src: Rect; x: number; y: number; delay: number};
/** width,heightは標準の表示サイズ、x,yは表示位置のずれ。framesがあればアニメーション */
export type Sprite = Size & {x: number; y: number} & ({source: Source; src: Rect; frames?: undefined} | {frames: Frame[]});

/** 画面側で順に実行する描画命令。色はARGB、matrixは5x5を行の順に並べたもの */
export type GraphicsOp =
	| {op: "create"; g: number; width: number; height: number}
	| {op: "dispose"; g: number}
	/** 透明度ごと置き換える */
	| {op: "clear"; g: number; color: number; rect?: Rect}
	/** 重ねて塗る */
	| {op: "fill"; g: number; color: number; rect: Rect}
	| {op: "draw"; g: number; source: Source; src: Rect; dest: Rect; matrix?: number[]}
	/** 表示に使うスプライトの定義。nullは破棄 */
	| {op: "sprite"; key: number; sprite: Sprite | null}
	/** アニメーションの描き直しの間隔(ミリ秒)。0以下なら止める */
	| {op: "timer"; ms: number};

const MAX = 8192;
const scale = (v: number, a: number, b: number) => Math.trunc(v * a / b);
const intersects = (a: Rect, b: Rect) => b.x < a.x + a.width && a.x < b.x + b.width && b.y < a.y + a.height && a.y < b.y + b.height;

/** 本家のSpriteAnime.AddFrameと同じく、スプライトの大きさからはみ出す分を切る(元画像側の位置は動かさない) */
export function makeFrame(size: Size, source: Source, src: Rect, x: number, y: number, delay: number): Frame {
	const [left, top] = [Math.max(0, x), Math.max(0, y)];
	const [width, height] = [Math.min(size.width, x + src.width) - left, Math.min(size.height, y + src.height) - top];
	return width > 0 && height > 0 ? {source, src: {...src, width, height}, x: left, y: top, delay} : {source: null, src, x, y, delay};
}

/** スプライトをdestに描く時の、元画像と範囲。elapsedはアニメーションの経過時間。描くものがなければnull */
export function place(s: Sprite, dest: Rect, elapsed = 0): {source: Source; src: Rect; dest: Rect} | null {
	if (!s.frames) {
		if (s.x === 0 && s.y === 0) { return {source: s.source, src: s.src, dest}; }
		return {source: s.source, src: s.src, dest: {
			x: dest.x + scale(s.x, dest.width, s.width), y: dest.y + scale(s.y, dest.height, s.height),
			width: scale(dest.width, s.src.width, s.width), height: scale(dest.height, s.src.height, s.height),
		}};
	}
	const total = s.frames.reduce((n, f) => n + f.delay, 0);
	if (total <= 0) { return null; }
	let rest = elapsed % total;
	const f = s.frames.find((v) => (rest -= v.delay) <= 0) ?? s.frames[0];
	return f.source && {source: f.source, src: f.src, dest: {
		x: dest.x + scale(s.x + f.x, dest.width, s.width), y: dest.y + scale(s.y + f.y, dest.height, s.height),
		width: scale(f.src.width, dest.width, s.width), height: scale(f.src.height, dest.height, s.height),
	}};
}

type Entry = {sprite: Sprite; key?: number; disposed?: boolean; start?: number};

/** GCREATEで作った画像と、スプライトの一覧。絵そのものは持たず、描画命令を画面側へ流す */
export class Graphics {
	private canvases = new Map<number, Size & {brush?: number}>();
	private resources: Map<string, Entry>;
	private sprites: Map<string, Entry>;
	private keys = 0;

	/** resourcesはCSVで定義されたスプライト(名前は大文字) */
	public constructor(private push: (op: GraphicsOp) => void, private now: () => number, resources: Iterable<[string, Sprite]> = []) {
		this.resources = new Map([...resources].map(([name, sprite]) => [name, {sprite}]));
		this.sprites = new Map(this.resources);
	}

	public canvas(id: number): (Size & {brush?: number}) | undefined { return this.canvases.get(id); }
	public create(id: number, {width, height}: Size): void {
		this.canvases.set(id, {width, height});
		this.push({op: "create", g: id, width, height});
	}
	public dispose(id: number): void {
		this.canvases.delete(id);
		this.push({op: "dispose", g: id});
	}
	public draw(op: GraphicsOp): void { this.push(op); }

	/** 作成済みのスプライト。元の画像が破棄されていれば無いものとして扱う */
	public sprite(name: string): Sprite | undefined {
		const e = this.sprites.get(name.toUpperCase());
		if (!e || e.disposed) { return undefined; }
		const s = e.sprite;
		return s.frames || "path" in s.source || this.canvases.has(s.source.g) ? s : undefined;
	}
	public add(name: string, sprite: Sprite): void { this.sprites.set(name.toUpperCase(), {sprite}); }
	public remove(name: string): void {
		const e = this.sprites.get(name.toUpperCase());
		if (!e) { return; }
		// CSVのスプライトは一覧を元に戻しても使えないままになる(本家の動作)
		if (e.sprite.frames) { e.sprite.frames = []; } else { e.disposed = true; }
		if (e.key !== undefined) { this.push({op: "sprite", key: e.key, sprite: null}); }
		this.sprites.delete(name.toUpperCase());
	}
	public removeAll(resources: boolean): number {
		const n = this.sprites.size - (resources ? 0 : this.resources.size);
		if (resources) { this.resources.clear(); }
		this.sprites = new Map(this.resources);
		return n;
	}
	/** 定義を変えた後に呼ぶ。表示済みのものにも反映する */
	public changed(name: string): void {
		const e = this.sprites.get(name.toUpperCase());
		if (e?.key !== undefined) { this.push({op: "sprite", key: e.key, sprite: structured(e.sprite)}); }
	}
	/** 表示する時に呼ぶ。画面側で使う番号を返す。名前は後で別の絵に使い回されるので、この時点のものに結び付ける */
	public show(name: string): number | undefined {
		const e = this.sprites.get(name.toUpperCase());
		if (!e) { return undefined; }
		if (e.key === undefined) { e.key = ++this.keys; this.changed(name); }
		return e.key;
	}
	public elapsed(name: string): number {
		const e = this.sprites.get(name.toUpperCase())!;
		return this.now() - (e.start ??= this.now());
	}
	/** タイトルに戻る時。GCREATEで作った画像はすべて破棄する */
	public reset(): void {
		this.canvases.clear();
		for (const list of [this.sprites, this.resources]) {
			for (const [name, e] of list) {
				e.key = undefined;
				if (e.sprite.frames) { for (const f of e.sprite.frames) { if (f.source && "g" in f.source) { f.source = null; } } }
				else if ("g" in e.sprite.source) { list.delete(name); }
			}
		}
	}
}
/** 後の変更が送信待ちの命令に混ざらないように写しを作る */
const structured = (s: Sprite): Sprite => s.frames ? {...s, frames: s.frames.map((f) => ({...f}))} : {...s};

const id = (a: Args, i: number, name: string) => {
	const v = a.int(i);
	return v < 0n ? fail(`${name}: 画像の番号に負の値(${v})が指定されました`) : v > 0x7FFFFFFFn ? fail(`${name}: 画像の番号(${v})が大きすぎます`) : Number(v);
};
const int32 = (a: Args, i: number, name: string, zero = true) => {
	const v = a.int(i);
	if (v < -0x80000000n || v > 0x7FFFFFFFn || (!zero && v === 0n)) { fail(`${name}の第${i + 1}引数の値(${v})が範囲外です`); }
	return Number(v);
};
const rect = (a: Args, i: number, name: string): Rect =>
	({x: int32(a, i, name), y: int32(a, i + 1, name), width: int32(a, i + 2, name, false), height: int32(a, i + 3, name, false)});
const color = (a: Args, i: number, name: string) => {
	const v = a.int(i);
	return v < 0n || v > 0xFFFFFFFFn ? fail(`${name}: 色の値(${v})は0～0xFFFFFFFFでなければなりません`) : Number(v);
};
const size = (a: Args, i: number, name: string): Size => {
	const s = {width: int32(a, i, name), height: int32(a, i + 1, name)};
	for (const [k, v] of [["幅", s.width], ["高さ", s.height]] as const) { if (v <= 0 || v > MAX) { fail(`${name}: ${k}(${v})は1～${MAX}でなければなりません`); } }
	return s;
};
/** 数値の2次元か3次元の配列の、指定した要素から5x5を読む。256が1倍 */
function matrix(vm: VM, a: Args, i: number, name: string): number[] {
	const v = a.v(i);
	const cell = v.getCell(vm);
	const n = cell.dims.length;
	if (cell.type !== "number" || n < 2) { fail(`${name}: カラーマトリクスには数値の2次元か3次元の配列を指定してください`); }
	let index = v.reduceIndex(vm);
	const head: number[] = [];
	if (cell.isChar) {
		const full = index.length > n;
		head.push(full ? index[0] : Number(vm.int("TARGET")));
		if (full) { index = index.slice(1); }
	}
	const at = Array.from({length: n}, (_, k) => index[k] ?? 0);
	const [x, y] = [at[n - 2], at[n - 1]];
	if (x < 0 || y < 0 || x + 5 > cell.dims[n - 2] || y + 5 > cell.dims[n - 1]) { fail(`${name}: カラーマトリクスの位置(${x}, ${y})から5x5の範囲を読めません`); }
	head.push(...at.slice(0, n - 2));
	return Array.from({length: 25}, (_, k) => Number(cell.get(vm, [...head, x + Math.floor(k / 5), y + k % 5])) / 256);
}
/** 相対パスの . と .. を片付ける。フォルダの外を指していればnull */
function normalize(path: string): string | null {
	const out: string[] = [];
	for (const p of path.replace(/\\/g, "/").split("/")) {
		if (p === "..") { if (out.pop() === undefined) { return null; } } else if (p !== "." && p !== "") { out.push(p); }
	}
	return out.join("/").toUpperCase();
}

type Method = (vm: VM, a: Args) => bigint;
const state = (f: (s: Sprite) => number): Method => (vm, a) => { const s = vm.graphics.sprite(a.str(0)); return BigInt(s ? f(s) : 0); };

// 引数を調べる順序と、失敗した時に0を返すかエラーにするかは本家に合わせている
export const graphicsMethods: Record<string, Method> = {
	GCREATED: (vm, a) => vm.graphics.canvas(id(a, 0, "GCREATED")) ? 1n : 0n,
	GWIDTH: (vm, a) => BigInt(vm.graphics.canvas(id(a, 0, "GWIDTH"))?.width ?? 0),
	GHEIGHT: (vm, a) => BigInt(vm.graphics.canvas(id(a, 0, "GHEIGHT"))?.height ?? 0),
	GCREATE: (vm, a) => {
		const g = id(a, 0, "GCREATE");
		if (vm.graphics.canvas(g)) { return 0n; }
		vm.graphics.create(g, size(a, 1, "GCREATE"));
		return 1n;
	},
	GCREATEFROMFILE: (vm, a) => {
		const g = id(a, 0, "GCREATEFROMFILE");
		if (vm.graphics.canvas(g)) { return 0n; }
		const path = normalize((a.int(2, 0n) !== 0n ? "" : "resources/") + a.str(1));
		const s = path === null ? undefined : vm.external.imageSize?.(path);
		if (!s || s.width > MAX || s.height > MAX) { return 0n; }
		vm.graphics.create(g, s);
		const all = {x: 0, y: 0, width: s.width, height: s.height};
		vm.graphics.draw({op: "draw", g, source: {path: path!}, src: all, dest: all});
		return 1n;
	},
	GDISPOSE: (vm, a) => {
		const g = id(a, 0, "GDISPOSE");
		if (!vm.graphics.canvas(g)) { return 0n; }
		vm.graphics.dispose(g);
		return 1n;
	},
	GCLEAR: (vm, a) => {
		const g = id(a, 0, "GCLEAR");
		const c = color(a, 1, "GCLEAR");
		if (!vm.graphics.canvas(g)) { return 0n; }
		vm.graphics.draw({op: "clear", g, color: c, ...(a.n > 2 ? {rect: {x: a.num(2), y: a.num(3), width: a.num(4), height: a.num(5)}} : {})});
		return 1n;
	},
	GSETBRUSH: (vm, a) => {
		const g = vm.graphics.canvas(id(a, 0, "GSETBRUSH"));
		if (!g) { return 0n; }
		g.brush = color(a, 1, "GSETBRUSH");
		return 1n;
	},
	GFILLRECTANGLE: (vm, a) => {
		const g = id(a, 0, "GFILLRECTANGLE");
		const canvas = vm.graphics.canvas(g);
		if (!canvas) { return 0n; }
		const r = rect(a, 1, "GFILLRECTANGLE");
		vm.graphics.draw({op: "fill", g, color: canvas.brush ?? parseInt("FF" + vm.config.backColor, 16), rect: r});
		return 1n;
	},
	GSETCOLOR: (vm, a) => {
		const g = id(a, 0, "GSETCOLOR");
		const canvas = vm.graphics.canvas(g);
		if (!canvas) { return 0n; }
		const c = color(a, 1, "GSETCOLOR");
		const [x, y] = [int32(a, 2, "GSETCOLOR"), int32(a, 3, "GSETCOLOR")];
		if (x < 0 || x >= canvas.width || y < 0 || y >= canvas.height) { return 0n; }
		vm.graphics.draw({op: "clear", g, color: c, rect: {x, y, width: 1, height: 1}});
		return 1n;
	},
	GDRAWG: (vm, a) => {
		const [g, from] = [id(a, 0, "GDRAWG"), () => id(a, 1, "GDRAWG")];
		if (!vm.graphics.canvas(g)) { return 0n; }
		const source = {g: from()};
		if (!vm.graphics.canvas(source.g)) { return 0n; }
		const [dest, src] = [rect(a, 2, "GDRAWG"), rect(a, 6, "GDRAWG")];
		vm.graphics.draw({op: "draw", g, source, src, dest, ...(a.has(10) ? {matrix: matrix(vm, a, 10, "GDRAWG")} : {})});
		return 1n;
	},
	GDRAWSPRITE: (vm, a) => {
		const g = id(a, 0, "GDRAWSPRITE");
		if (!vm.graphics.canvas(g)) { return 0n; }
		const name = a.str(1);
		const s = vm.graphics.sprite(name);
		if (!s) { return 0n; }
		const dest = a.n >= 5 ? rect(a, 2, "GDRAWSPRITE") :
			{x: a.n > 2 ? int32(a, 2, "GDRAWSPRITE") : 0, y: a.n > 2 ? int32(a, 3, "GDRAWSPRITE") : 0, width: s.width, height: s.height};
		const m = a.has(6) ? {matrix: matrix(vm, a, 6, "GDRAWSPRITE")} : {};
		const p = place(s, dest, s.frames ? vm.graphics.elapsed(name) : 0);
		// 破棄された画像を使うフレームは何も描かない
		if (p && ("path" in p.source || vm.graphics.canvas(p.source.g))) { vm.graphics.draw({op: "draw", g, ...p, ...m}); }
		return 1n;
	},

	SPRITECREATED: state(() => 1),
	SPRITEWIDTH: state((s) => s.width),
	SPRITEHEIGHT: state((s) => s.height),
	SPRITEPOSX: state((s) => s.x),
	SPRITEPOSY: state((s) => s.y),
	SPRITEMOVE: (vm, a) => {
		const s = vm.graphics.sprite(a.str(0));
		if (!s) { return 0n; }
		s.x += int32(a, 1, "SPRITEMOVE");
		s.y += int32(a, 2, "SPRITEMOVE");
		vm.graphics.changed(a.str(0));
		return 1n;
	},
	SPRITESETPOS: (vm, a) => {
		const s = vm.graphics.sprite(a.str(0));
		if (!s) { return 0n; }
		[s.x, s.y] = [int32(a, 1, "SPRITESETPOS"), int32(a, 2, "SPRITESETPOS")];
		vm.graphics.changed(a.str(0));
		return 1n;
	},
	SPRITECREATE: (vm, a) => {
		const name = a.str(0);
		if (name === "" || vm.graphics.sprite(name)) { return 0n; }
		const g = id(a, 1, "SPRITECREATE");
		const canvas = vm.graphics.canvas(g);
		if (!canvas) { return 0n; }
		const all = {x: 0, y: 0, width: canvas.width, height: canvas.height};
		const src = a.n > 2 ? rect(a, 2, "SPRITECREATE") : all;
		if (!intersects(src, all)) { fail("SPRITECREATE: 元の画像の範囲外が指定されました"); }
		vm.graphics.add(name, {x: 0, y: 0, width: Math.abs(src.width), height: Math.abs(src.height), source: {g}, src});
		return 1n;
	},
	SPRITEDISPOSE: (vm, a) => {
		if (!vm.graphics.sprite(a.str(0))) { return 0n; }
		vm.graphics.remove(a.str(0));
		return 1n;
	},
	SPRITEDISPOSEALL: (vm, a) => BigInt(vm.graphics.removeAll(a.int(0) !== 0n)),
	SPRITEANIMECREATE: (vm, a) => {
		const name = a.str(0);
		if (name === "" || vm.graphics.sprite(name)) { return 0n; }
		vm.graphics.add(name, {x: 0, y: 0, ...size(a, 1, "SPRITEANIMECREATE"), frames: []});
		return 1n;
	},
	SPRITEANIMEADDFRAME: (vm, a) => {
		const name = a.str(0);
		const s = vm.graphics.sprite(name);
		if (!s) { return 0n; }
		if (!s.frames) { return fail(`SPRITEANIMEADDFRAME: ${name}はアニメーションのスプライトではありません`); }
		const g = id(a, 1, "SPRITEANIMEADDFRAME");
		const canvas = vm.graphics.canvas(g);
		if (!canvas) { return 0n; }
		const r = rect(a, 2, "SPRITEANIMEADDFRAME");
		if (r.width <= 0 || r.height <= 0 || r.x < 0 || r.x + r.width > canvas.width || r.y < 0 || r.y + r.height > canvas.height) { return 0n; }
		const [x, y] = [int32(a, 6, "SPRITEANIMEADDFRAME"), int32(a, 7, "SPRITEANIMEADDFRAME")];
		const delay = a.int(8);
		if (delay <= 0n || delay > 0x7FFFFFFFn) { return 0n; }
		s.frames.push(makeFrame(s, {g}, r, x, y, Number(delay)));
		vm.graphics.changed(name);
		return 1n;
	},
	SETANIMETIMER: (vm, a) => {
		const ms = a.int(0);
		if (ms < -0x80000000n || ms > 32767n) { fail(`SETANIMETIMERの値(${ms})が範囲外です`); }
		vm.graphics.draw({op: "timer", ms: Number(ms)});
		return 1n;
	},
};
