import type {Output, Piece, Style} from "../engine/src/index";
import type {Sprite} from "./sprites";
import {loadAsset} from "./storage";
import type {Settings} from "./worker";

/** 文字を種類ごとに分ける。1=半角 2=和文(どのフォントでも全角幅) 3=記号・罫線(幅がフォント次第) */
function kind(c: number): 1 | 2 | 3 {
	if (c < 0x80 || (c >= 0xFF61 && c <= 0xFF9F)) { return 1; }
	if ((c >= 0x3000 && c <= 0x30FF) || (c >= 0x3400 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7A3) || (c >= 0xFF01 && c <= 0xFF60)) { return 2; }
	return 3;
}

const MIN_COLUMNS = 40;

/** ゲーム画面。半角=0.5文字、全角=1文字の升目を保って行を並べる */
export class Screen {
	private lines: HTMLElement[] = [];
	private generation = 1;
	private active = 0;
	private settings!: Settings;
	private sprites = new Map<string, Sprite>();
	private bitmaps = new Map<string, Promise<ImageBitmap | null>>();
	private grid = false;
	private island: HTMLElement;
	public zoom = Number(localStorage.getItem("zoom")) || 1;
	public wrap = localStorage.getItem("wrap") === "1";

	private observer: ResizeObserver;
	/** 桁数を画面に合わせている時の値。ゲームの指定どおりならnull */
	public columns: number | null | undefined;

	/** resizeは桁数が決まった時と変わった時に呼ばれる */
	public constructor(private view: HTMLElement, private log: HTMLElement, private id: string, private auto: boolean, private resize: (columns: number | null) => void) {
		this.island = document.createElement("div");
		this.island.className = "island";
		view.append(this.island);
		this.observer = new ResizeObserver(() => { const b = this.atBottom(); this.fit(); if (b) { this.bottom(); } });
		this.observer.observe(view);
	}
	public dispose(): void { this.observer.disconnect(); this.island.remove(); }

	public setup(s: Settings, sprites: Map<string, Sprite>): void {
		this.settings = s;
		this.sprites = sprites;
		const font = `"${s.fontName.replace(/["\\]/g, "")}", "ＭＳ ゴシック", "MS Gothic", "BIZ UDGothic", "Osaka-Mono", "Noto Sans Mono CJK JP", "Noto Sans CJK JP", "Noto Sans JP", monospace`;
		this.log.style.fontFamily = font;
		this.log.style.color = "#" + s.foreColor;
		this.log.style.setProperty("--focus", "#" + s.focusColor);
		// 使われているフォントの文字幅を測り、半角0.5・全角1になるよう補正する
		const ctx = document.createElement("canvas").getContext("2d")!;
		ctx.font = `100px ${font}`;
		const w = (t: string) => ctx.measureText(t).width;
		this.grid = [["i", 50], ["W", 50], ["あ", 100], ["─", 100], ["★", 100], ["█", 100]].every(([t, n]) => Math.abs(w(t as string) - (n as number)) < 1);
		ctx.font = "100px monospace";
		this.log.style.setProperty("--half-gap", `${(50 - w("0")) / 100}em`);
		this.fit();
	}

	public fit(): void {
		if (!this.settings || this.view.clientWidth === 0) { return; }
		let em = this.settings.columns / 2;
		const inner = this.view.clientWidth - 12;
		// 画面が十分広ければゲーム指定の文字サイズまで広げる
		const size = Math.min(inner / (em + 0.05), Math.max(this.settings.fontSize, 18)) * this.zoom;
		// 全角の途中で終わらないように偶数にする。狭すぎるとゲームの計算が負になって止まるので、下限より先は横スクロールにする
		const columns = this.auto ? Math.max(MIN_COLUMNS, Math.floor(inner / size - 0.05 + 1e-6) * 2) : null;
		if (columns !== null) { em = columns / 2; }
		if (columns !== this.columns) { this.columns = columns; this.resize(columns); }
		this.log.style.fontSize = `${size}px`;
		this.log.style.lineHeight = String(Math.max(1, this.settings.lineHeight / this.settings.fontSize));
		this.log.style.width = this.wrap ? `${Math.min(em + 0.05, inner / size)}em` : `${em + 0.05}em`;
		this.island.style.font = getComputedStyle(this.log).font;
	}
	public setZoom(z: number): void {
		this.zoom = Math.max(0.5, Math.min(5, z));
		localStorage.setItem("zoom", String(this.zoom));
		this.fit();
	}
	public setWrap(w: boolean): void { this.wrap = w; localStorage.setItem("wrap", w ? "1" : "0"); this.fit(); }
	public setAuto(on: boolean): void { this.auto = on; this.fit(); }
	public atBottom(): boolean { return this.view.scrollHeight - this.view.scrollTop - this.view.clientHeight < 40; }
	public bottom(): void { this.view.scrollTop = this.view.scrollHeight; }

	/** 入力待ちになった時に呼ぶ。新しいボタンだけを有効にする。keepで新しいボタンが無ければ前のまま */
	public activate(keep: boolean): void {
		const fresh = this.log.querySelector(`[data-gen="${this.generation}"]`) !== null;
		if (!fresh && keep) { return; }
		this.active = this.generation;
		for (const b of this.log.querySelectorAll<HTMLElement>("[data-gen]")) {
			const on = b.dataset.gen === String(this.active);
			b.classList.toggle("on", on);
			if (!on) { b.removeAttribute("data-gen"); }
		}
	}
	/** いま選べる選択肢のうち、番号のもの(表示順・重複なし) */
	public numbers(): string[] {
		const values = [...this.log.querySelectorAll<HTMLElement>(".button.on")].map((b) => b.dataset.value!);
		return [...new Set(values.filter((v) => /^[+-]?\d+$/.test(v)))];
	}
	/** 入力が確定した。これ以降のボタンは次の世代になる */
	public advance(): void { this.generation += 1; }

	public apply(out: Output[], other: (o: Output) => void): void {
		const frag = document.createDocumentFragment();
		for (const o of out) {
			switch (o.type) {
				case "content": {
					const div = this.line(o.children);
					if (o.align !== "LEFT") { div.style.textAlign = o.align.toLowerCase(); }
					this.lines.push(div);
					frag.append(div);
					break;
				}
				case "line": {
					const div = document.createElement("div");
					div.className = "rule";
					const width = [...o.value].reduce((n, c) => n + (kind(c.codePointAt(0)!) === 1 ? 1 : 2), 0);
					div.append(this.span(o.value.repeat(Math.max(1, Math.floor((this.columns ?? this.settings.columns) / width))), o.style));
					this.lines.push(div);
					frag.append(div);
					break;
				}
				case "clear":
					for (const l of this.lines.splice(Math.max(0, this.lines.length - o.count))) { l.remove(); }
					break;
				case "background": this.view.style.background = "#" + o.color; break;
				case "island":
					this.island.replaceChildren(...(o.children ?? []).map((l) => this.line(l)));
					break;
				default: other(o);
			}
		}
		this.log.append(frag);
		const max = Math.min(this.settings.maxLog, 3000);
		if (this.lines.length > max) { for (const l of this.lines.splice(0, this.lines.length - max)) { l.remove(); } }
	}

	private line(pieces: Piece[]): HTMLElement {
		const div = document.createElement("div");
		let button: HTMLElement | null = null;
		let no: number | undefined;
		for (const p of pieces) {
			if (p.button === undefined) { button = null; no = undefined; }
			else if (p.button !== no) {
				no = p.button;
				button = document.createElement("span");
				if (p.value !== undefined) {
					button.className = "button";
					button.dataset.value = p.value;
					button.dataset.gen = String(this.generation);
				}
				if (p.title) { button.title = p.title; }
				div.append(button);
			}
			const el = p.img ? this.image(p.img) : p.shape ? this.shape(p.shape, p.style) : this.span(p.text, p.style);
			if (p.pos !== undefined) {
				const target = button ?? el;
				target.classList.add("fixed");
				target.style.left = `${p.pos / 100}em`;
			}
			(button ?? div).append(el);
		}
		if (pieces.length === 0) { div.append("\u200b"); }
		return div;
	}

	private span(text: string, s: Style): HTMLElement {
		const el = document.createElement("span");
		if (s.color !== this.settings.foreColor) { el.style.color = "#" + s.color; }
		if (s.focus !== this.settings.focusColor) { el.style.setProperty("--focus", "#" + s.focus); }
		if (s.bold) { el.style.fontWeight = "bold"; }
		if (s.italic) { el.style.fontStyle = "italic"; }
		if (s.underline || s.strike) { el.style.textDecoration = `${s.underline ? "underline" : ""} ${s.strike ? "line-through" : ""}`; }
		if (this.grid) { el.textContent = text; return el; }
		let run = "";
		let now = 0;
		const flush = () => {
			if (run === "") { return; }
			if (now === 1) {
				const h = document.createElement("span");
				h.className = "half";
				h.textContent = run;
				el.append(h);
			} else { el.append(run); }
			run = "";
		};
		for (const c of text) {
			const k = kind(c.codePointAt(0)!);
			if (k !== now) { flush(); now = k; }
			if (k === 3) {
				const f = document.createElement("span");
				f.className = "full";
				f.textContent = c;
				el.append(f);
			} else { run += c; }
		}
		flush();
		return el;
	}

	private shape(s: NonNullable<Piece["shape"]>, style: Style): HTMLElement {
		const el = document.createElement("span");
		el.className = "shape";
		el.style.width = `${(s.x + s.width) / 100}em`;
		if (s.type === "rect") {
			const r = document.createElement("span");
			r.style.cssText = `left:${s.x / 100}em;top:${s.y / 100}em;width:${s.width / 100}em;height:${s.height / 100}em`;
			r.style.background = "#" + style.color;
			el.append(r);
		}
		return el;
	}

	private image(img: NonNullable<Piece["img"]>): HTMLElement {
		const el = document.createElement("span");
		const s = this.sprites.get(img.src.toUpperCase());
		if (!s) { el.textContent = `[画像:${img.src}]`; el.className = "missing"; return el; }
		el.className = "shape";
		const h = img.height ? Math.abs(img.height) : img.width ? img.width * s.height / s.width : 100;
		const w = img.width ? Math.abs(img.width) : h * s.width / s.height;
		el.style.width = `${w / 100}em`;
		const c = document.createElement("canvas");
		c.width = s.width;
		c.height = s.height;
		c.style.cssText = `left:0;top:${(img.ypos ?? 0) / 100}em;width:${w / 100}em;height:${h / 100}em`;
		el.append(c);
		void this.bitmap(s.path).then((b) => { if (b) { c.getContext("2d")!.drawImage(b, s.x, s.y, s.width, s.height, 0, 0, s.width, s.height); } });
		return el;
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
