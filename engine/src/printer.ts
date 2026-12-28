import {parseHtml} from "./html";
import type {EraGenerator, Output, Piece, Reply, Request, Style} from "./statement";
import {byteLen, padWidth, readInt} from "./strutil";

type Segment = {text: string; value?: string};

/** Emuera の ButtonStringCreator と同じ規則で "[0] はい  [1] いいえ" をボタンに分割する */
export function splitButtons(text: string): Segment[] {
	const whole: Segment[] = [{text}];
	if (!text.includes("[") || !text.includes("]")) { return whole; }
	const tokens: string[] = [];
	let start = 0;
	let inside = false;
	const cut = (i: number) => { if (i > start) { tokens.push(text.slice(start, i)); start = i; } };
	const isSpace = (c: string) => c === " " || c === "　" || c === "\t";
	for (let i = 0; i < text.length; ++i) {
		if (text[i] === "[") {
			if (inside) { return whole; }
			cut(i); inside = true;
		} else if (text[i] === "]") {
			if (!inside) { return whole; }
			cut(i + 1); inside = false;
		} else if (!inside && isSpace(text[i])) {
			cut(i);
			while (i + 1 < text.length && isSpace(text[i + 1])) { ++i; }
			cut(i + 1);
		}
	}
	cut(text.length);

	const core = (t: string): string | undefined => {
		const m = /^\[[\s　]*([+-]?[0-9][0-9a-fA-FxXpP]*)[\s　]*\]$/.exec(t);
		const n = m && readInt(m[1], 0);
		return n && n[1] === m[1].length ? n[0].toString() : undefined;
	};
	const cores = tokens.map(core);
	const count = cores.filter((c) => c !== undefined).length;
	if (count === 0) { return whole; }
	if (count === 1) { return [{text, value: cores.find((c) => c !== undefined)}]; }

	const isText = (i: number) => cores[i] === undefined && !isSpace(tokens[i][0]);
	const first = cores.findIndex((c) => c !== undefined);
	const last = cores.length - 1 - [...cores].reverse().findIndex((c) => c !== undefined);
	const before = tokens.some((_, i) => i < first && isText(i));
	const after = tokens.some((_, i) => i > last && isText(i));
	const right = !before && after;
	const left = before && !after;
	const etc = !right && !left;

	const out: Segment[] = [];
	let buf = "";
	let value: string | undefined;
	let state = 0;
	const reduce = () => { if (buf !== "") { out.push({text: buf, value}); buf = ""; value = undefined; } };
	for (let i = 0; i < tokens.length; ++i) {
		if (cores[i] !== undefined) {
			if ((state & 1) === 1 || right) {
				reduce(); buf = tokens[i]; value = cores[i]; state = 1;
			} else if (left) {
				buf += tokens[i]; value = cores[i]; reduce(); state = 0;
			} else {
				buf += tokens[i]; value = cores[i]; state = 1;
			}
		} else if (isSpace(tokens[i][0])) {
			if ((state & 3) === 3 && etc && tokens[i].length >= 2) { reduce(); state = 0; }
			buf += tokens[i];
		} else {
			buf += tokens[i];
			state |= 2;
		}
	}
	reduce();
	return out;
}

const sameStyle = (a: Style, b: Style) => a === b || (a.color === b.color && a.font === b.font && a.focus === b.focus &&
	a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.underline === b.underline);

export default class Printer {
	private queue: Output[] = [];
	private chunks: Array<Piece & {plain?: boolean}> = [];
	private buttonId = 0;
	private lastEmpty = false;
	private lines: string[] = [];

	public align: "LEFT" | "CENTER" | "RIGHT" = "LEFT";
	public style: Style;
	public background: string;
	public draw = true;
	/** SKIPDISP */
	public skip = false;
	public lineCount = 0;
	public lastTemp = false;

	public constructor(
		private emit: (out: Output[]) => void,
		public readonly base: Style,
		public readonly baseBackground: string,
		private cellWidth: number,
		private maxLog: number,
		/** 画像の名前から、画面側での番号を得る */
		private sprite: (name: string) => number | undefined,
	) {
		this.style = base;
		this.background = baseBackground;
	}

	public setStyle(diff: Partial<Style>): void { this.style = {...this.style, ...diff}; }
	public resetStyle(): void { this.style = this.base; this.align = "LEFT"; }
	public get isLineStart(): boolean { return this.chunks.length === 0; }
	public getLine(fromLast: number): string { return this.lines[this.lines.length - 1 - fromLast] ?? ""; }

	public push(o: Output): void {
		this.queue.push(o);
		if (this.queue.length >= 256) { this.flush(); }
	}
	public flush(): void {
		if (this.queue.length > 0) { this.emit(this.queue); this.queue = []; }
	}

	public print(text: string, opt: {plain?: boolean; ignoreColor?: boolean} = {}): void {
		if (this.skip || text === "") { return; }
		const style = opt.ignoreColor ? {...this.style, color: this.base.color} : this.style;
		const parts = text.split("\n");
		for (let i = 0; i < parts.length; ++i) {
			if (i > 0) { this.newline(); }
			if (parts[i] !== "") { this.chunks.push({text: parts[i], style, plain: opt.plain}); }
		}
	}
	public button(text: string, value: string): void {
		if (this.skip || text === "") { return; }
		this.chunks.push({text: text.replace(/\n/g, ""), style: this.style, button: ++this.buttonId, value});
	}
	/** PRINTC系: 桁をそろえた1つのボタンとして追加する */
	public printC(text: string, right: boolean, value?: string, ignoreColor = false): void {
		if (this.skip || text === "") { return; }
		const cell = right ? padWidth(text, this.cellWidth, false) : padWidth(text, this.cellWidth + 1, true);
		value ??= splitButtons(text).find((s) => s.value !== undefined)?.value;
		const style = ignoreColor ? {...this.style, color: this.base.color} : this.style;
		this.chunks.push({text: cell, style, button: ++this.buttonId, value});
	}
	public piece(p: Omit<Piece, "style">): void {
		if (!this.skip) { this.chunks.push(...this.bind([{...p, style: this.style}])); }
	}

	private bind(pieces: Piece[]): Piece[] {
		for (const {img} of pieces) {
			const key = img && this.sprite(img.src);
			if (key !== undefined) { img!.sprite = key; }
		}
		return pieces;
	}

	/** 溜まっている文字を行として確定する。forceなら空行も出す */
	public newline(force = true): void {
		if (this.skip || (!force && this.chunks.length === 0)) { return; }
		this.addLine(this.layout(this.chunks), this.align);
		this.chunks = [];
	}
	public printLine(text: string): void { this.newline(false); this.print(text); this.newline(); }

	private addLine(children: Piece[], align: Printer["align"]): void {
		this.dropTemp();
		this.push({type: "content", align, children});
		const text = children.map((c) => c.text).join("");
		this.lastEmpty = text === "" && children.length === 0;
		this.log(text);
	}
	private log(text: string): void {
		this.lineCount += 1;
		this.lines.push(text);
		if (this.lines.length > this.maxLog * 2) { this.lines.splice(0, this.maxLog); }
	}

	private layout(chunks: Printer["chunks"]): Piece[] {
		const out: Piece[] = [];
		let i = 0;
		while (i < chunks.length) {
			const {plain, ...c} = chunks[i];
			if (c.button !== undefined || c.img || c.shape || plain) { out.push(c); ++i; continue; }
			// 色が途中で変わっても1つのボタンになるよう、連続する文字列をつないでから分割する
			let end = i;
			let text = "";
			for (; end < chunks.length; ++end) {
				const n = chunks[end];
				if (n.button !== undefined || n.img || n.shape || n.plain) { break; }
				text += n.text;
			}
			let used = 0;
			for (const seg of splitButtons(text)) {
				const id = seg.value === undefined ? undefined : ++this.buttonId;
				let rest = seg.text.length;
				while (rest > 0) {
					const n = chunks[i];
					const t = n.text.substr(used, rest);
					rest -= t.length;
					used += t.length;
					const prev = out[out.length - 1] as Piece | undefined;
					if (prev !== undefined && prev.button === id && !prev.img && !prev.shape && sameStyle(prev.style, n.style)) {
						prev.text += t;
					} else {
						out.push(id === undefined ? {text: t, style: n.style} : {text: t, style: n.style, button: id, value: seg.value});
					}
					if (used >= n.text.length) { ++i; used = 0; }
				}
			}
			i = end;
		}
		return out;
	}

	public html(text: string, toBuffer = false): void {
		if (this.skip) { return; }
		const lines = parseHtml(text, this.base, () => ++this.buttonId);
		for (const l of lines) { this.bind(l.pieces); }
		if (toBuffer) { for (const l of lines) { this.chunks.push(...l.pieces); } return; }
		this.newline(false);
		for (const l of lines) { this.addLine(l.pieces, l.align); }
	}
	public island(text: string | null): void {
		this.push({type: "island", children: text === null ? null : parseHtml(text, this.base, () => ++this.buttonId).map((l) => this.bind(l.pieces))});
	}

	public rule(value: string): void {
		if (this.skip) { return; }
		this.newline(false);
		this.dropTemp();
		this.push({type: "line", value: value === "" ? "-" : value, style: this.style});
		this.lastEmpty = false;
		this.log(value);
	}

	/** 次の行が出る時に消える行(REUSELASTLINE) */
	public temporary(text: string): void {
		this.newline(false);
		this.print(text);
		this.newline();
		this.lastTemp = true;
	}
	private dropTemp(): void { if (this.lastTemp) { this.lastTemp = false; this.clear(1); } }

	public clear(count: number): void {
		count = Math.min(count, this.lineCount);
		if (count <= 0) { return; }
		this.push({type: "clear", count});
		this.lineCount -= count;
		this.lines.length = Math.max(0, this.lines.length - count);
		this.lastTemp = false;
	}
	public get lastLineEmpty(): boolean { return this.lastEmpty; }

	public setBackground(color: string): void {
		this.background = color;
		this.push({type: "background", color});
	}

	/** 入力待ち。表示を画面へ送ってから呼び出し元へ制御を返す */
	public *request(req: Request): EraGenerator<Reply> {
		this.newline(false);
		this.flush();
		return yield req;
	}

	public static width = byteLen;
}
