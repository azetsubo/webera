// Emuera本体のセーブデータ(バイナリ形式・版1808)と、weberaのセーブ形式を相互に変換する。
import type {SaveFile, Shaped} from "../engine/src/index";
import {decodeText} from "./text";

type Vars = Record<string, Shaped>;
const MAGIC = 0x0A1A0A0D41524589n;
const MAGIC_ZIP = 0x0A50495A41524589n;
const KINDS = ["game", "global", "var", "chara"];
const BROKEN = "セーブデータが壊れているか、対応していない形式です";
const [SEPARATOR, EOC, EOF] = [0xFD, 0xFE, 0xFF];
const utf16 = new TextDecoder("utf-16le");

class Reader {
	private at = 0;
	private view: DataView;
	public constructor(private bytes: Uint8Array) { this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
	public byte(): number { return this.view.getUint8(this.at++); }
	public i32(): number { this.at += 4; return this.view.getInt32(this.at - 4, true); }
	public i64(): bigint { this.at += 8; return this.view.getBigInt64(this.at - 8, true); }
	public u64(): bigint { return BigInt.asUintN(64, this.i64()); }
	public rest(): Uint8Array<ArrayBuffer> { return this.bytes.slice(this.at); }
	public get left(): number { return this.bytes.length - this.at; }
	public str(): string {
		let size = 0;
		for (let shift = 0; ; shift += 7) {
			const b = this.byte();
			size += (b & 0x7F) * 2 ** shift;
			if (b < 0x80) { break; }
		}
		if (size > this.left) { throw new Error(BROKEN); }
		this.at += size;
		return utf16.decode(this.bytes.subarray(this.at - size, this.at));
	}
	/** 値の大きさに応じて1～9バイトで書かれた整数 */
	public int(b = this.byte()): number | string {
		if (b <= 0xCF) { return b; }
		switch (b) {
			case 0xD0: this.at += 2; return this.view.getInt16(this.at - 2, true);
			case 0xD1: return this.i32();
			case 0xD2: { const v = this.i64(); return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString(); }
		}
		throw new Error(BROKEN);
	}

	/** 配列。0の連続と、行・面の終わりが省略されている */
	public array(type: Shaped["type"], rank: number): Shaped {
		const dims = Array.from({length: rank}, () => this.i32());
		if (dims.some((d) => d < 0) || dims.reduce((a, b) => a * b, 1) > 2e7) { throw new Error(BROKEN); }
		const empty = type === "number" ? 0 : "";
		const data: unknown[] = [];
		const at = dims.map(() => 0);
		/** 後ろからn番目の添字を進め、それより下を0に戻す */
		const step = (n: number, count: number) => {
			if (n >= rank) { throw new Error(BROKEN); }
			at[rank - 1 - n] += count;
			at.fill(0, rank - n);
		};
		for (;;) {
			const b = this.byte();
			if (b === 0xFF) { return {type, dims, data}; }
			if (b >= 0xF0 && b <= 0xF2) { step(b - 0xF0, Number(this.int())); continue; }
			if (b === 0xE0 || b === 0xE1) { step(b - 0xDF, 1); continue; }
			const v = type === "number" ? this.int(b) : b === 0xD8 ? this.str() : null;
			if (v === null || at.some((x, i) => x >= dims[i])) { throw new Error(BROKEN); }
			const off = at.reduce((o, x, i) => o * dims[i] + x, 0);
			while (data.length < off) { data.push(empty); }
			data[off] = v;
			at[rank - 1] += 1;
		}
	}

	/** 変数を終わりの印まで読む */
	public vars(): Vars {
		const out: Vars = {};
		let user = false;
		for (;;) {
			const code = this.byte();
			if (code === SEPARATOR) { user = true; continue; }
			if (code === EOC || code === EOF) { return out; }
			const rank = code & 0x0F;
			if (code > 0x13 || rank > 3) { throw new Error(BROKEN); }
			const type = code < 0x10 ? "number" : "string";
			const name = this.str().toUpperCase();
			out[name] = rank > 0 ? this.array(type, rank) : {type, dims: [], data: [type === "number" ? this.int() : this.str()]};
			if (user) { out[name].user = true; }
		}
	}
}

export type Converted = {file: string; data: string; text: string; code: number; lost: boolean};

async function gunzip(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
	return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

export async function convertSave(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Converted> {
	let r = new Reader(bytes);
	const magic = bytes.length >= 16 ? r.u64() : 0n;
	if (magic !== MAGIC && magic !== MAGIC_ZIP) {
		if (/^-?\d+\r?\n-?\d+\r?\n/.test(decodeText(bytes.slice(0, 4096)))) {
			throw new Error("テキスト形式のセーブデータには対応していません。Emueraの設定で「セーブデータをバイナリ形式で保存する」をオンにし、セーブし直したものを選んでください");
		}
		throw new Error("Emueraのセーブデータではありません");
	}
	if (r.i32() !== 1808) { throw new Error(BROKEN); }
	for (let n = r.i32(); n > 0; --n) { r.i32(); }
	if (magic === MAGIC_ZIP) { r = new Reader(await gunzip(r.rest())); }
	try {
		const kind = KINDS[r.byte()];
		const file = saveName(kind, name);
		const [code, version] = [Number(r.i64()), Number(r.i64())];
		const text = r.str();
		const charas = kind === "game" || kind === "chara" ? Array.from({length: Number(r.i64())}, () => r.vars()) : undefined;
		const vars = kind === "chara" ? {} : r.vars();
		// 続きがあれば、MAP・XML・DataTableの保存データ
		const lost = kind !== "chara" && r.left > 0 && r.byte() !== EOF;
		return {file, text, code, lost, data: JSON.stringify({format: "webera", kind, code, version, text, vars, charas})};
	} catch (e) {
		throw e instanceof RangeError ? new Error(BROKEN) : e;
	}
}

/** ダウンロード時に付く " (1)" などを除き、本来のファイル名に戻す */
function saveName(kind: string | undefined, name: string): string {
	if (kind === "global") { return "global.sav"; }
	const base = name.replace(/^.*[\\/]/, "").replace(/ ?\(\d+\)(?=\.[^.]*$)/, "");
	const m = kind === "game" ? /^save(\d+)\.sav$/i.exec(base) : kind === "var" || kind === "chara" ? new RegExp(`^${kind}_(.+)\\.dat$`, "i").exec(base) : null;
	if (!m) { throw new Error(kind ? "ファイル名を元の名前(save00.savなど)に戻してから選んでください" : BROKEN); }
	return kind === "game" ? `save${String(Number(m[1])).padStart(2, "0")}.sav` : `dat/${kind}_${m[1]}.dat`;
}

/** SAVETEXTで書かれた文章かどうか。セーブデータではないので、変換せずそのまま受け渡しする */
const isText = (name: string) => !/^(dat\/.+\.dat|[^/]+\.sav)$/i.test(name);

/** weberaで持っているファイルを、ゲームのフォルダに重ねられる名前と中身にする */
export function exportFiles(files: Iterable<[string, string]>, describe: (raw: string) => SaveFile<Shaped>): Record<string, Uint8Array> {
	const out: Record<string, Uint8Array> = {};
	for (const [name, raw] of files) {
		if (!isText(name)) { out[name.includes("/") ? name : "sav/" + name] = writeSave(describe(raw)); continue; }
		// 本家と同じく、番号のものはsav、名前のものはゲームのフォルダから見た場所に、BOM付きのUTF-8で置く
		let path = "sav/" + name;
		if (name.startsWith("text/")) {
			path = name.slice(5).replace(/\\/g, "/").replace(/\.\.\//g, "");
			if (/^\/|:/.test(path)) { continue; }
			if (!/\.[^./]+$/.test(path)) { path += ".txt"; }
		}
		out[path] = new TextEncoder().encode("\uFEFF" + raw);
	}
	return out;
}

/** 番号付きの文章(txt00.txtなど)なら、weberaでの名前を返す */
export function textName(name: string): string | undefined {
	const m = /(?:^|[\\/])txt(\d+)(?: ?\(\d+\))?\.txt$/i.exec(name);
	return m ? `txt${m[1].padStart(2, "0")}.txt` : undefined;
}

/** セーブデータのZIPから取り込むものを選ぶ。名前付きの文章は、weberaが書き出したZIPの並びの時だけ取り込む */
export function pickSaves<T>(files: Iterable<[string, T]>): Map<string, T> {
	const all = [...files];
	const ours = all.some(([n]) => /^(sav|dat)\//.test(n)) && !all.some(([n]) => /\.erb$/i.test(n));
	return new Map(all.flatMap(([n, v]): [string, T][] => {
		if (/\.(sav|dat|json)$/i.test(n) || textName(n)) { return [[n, v]]; }
		return ours && /\.txt$/i.test(n) ? [["text/" + n, v]] : [];
	}));
}

class Writer {
	private buf = new Uint8Array(4096);
	private view = new DataView(this.buf.buffer);
	private at = 0;
	private room(n: number): number {
		if (this.at + n > this.buf.length) {
			const next = new Uint8Array(Math.max(this.buf.length * 2, this.at + n));
			next.set(this.buf);
			this.buf = next;
			this.view = new DataView(next.buffer);
		}
		this.at += n;
		return this.at - n;
	}
	public byte(b: number): void { const p = this.room(1); this.buf[p] = b; }
	public i32(n: number): void { const p = this.room(4); this.view.setInt32(p, n, true); }
	public i64(n: bigint): void { const p = this.room(8); this.view.setBigInt64(p, n, true); }
	public str(s: string): void {
		let n = s.length * 2;
		while (n > 127) { this.byte(n % 128 + 128); n = Math.floor(n / 128); }
		this.byte(n);
		const p = this.room(s.length * 2);
		for (let i = 0; i < s.length; ++i) { this.view.setUint16(p + i * 2, s.charCodeAt(i), true); }
	}
	public int(v: bigint): void {
		if (v >= 0n && v <= 0xCFn) { this.byte(Number(v)); }
		else if (v === BigInt.asIntN(16, v)) { this.byte(0xD0); const p = this.room(2); this.view.setInt16(p, Number(v), true); }
		else if (v === BigInt.asIntN(32, v)) { this.byte(0xD1); this.i32(Number(v)); }
		else { this.byte(0xD2); this.i64(v); }
	}
	public variable(name: string, {type, dims, data}: Shaped): void {
		const text = type === "string";
		const rank = dims.length;
		this.byte((text ? 0x10 : 0) + rank);
		this.str(name);
		if (rank === 0) { if (text) { this.str(String(data[0] ?? "")); } else { this.int(BigInt(data[0] as number ?? 0)); } return; }
		for (const d of dims) { this.i32(d); }
		// 何段目の空きがいくつ続いているか。値を書く直前に、大きい段から順に書く
		const skip = dims.map(() => 0);
		const size = dims.reduce((a, b) => a * b, 1);
		let end = Math.min(data.length, size);
		while (end > 0 && isEmpty(data[end - 1])) { --end; }
		/** 段ごとの1区切りの要素数。[1, 行, 面] */
		const unit = dims.map((_, n) => dims.slice(rank - n).reduce((a, b) => a * b, 1));
		const used = dims.map(() => false);
		for (let i = 0; i < end; ++i) {
			if (isEmpty(data[i])) { skip[0] += 1; } else {
				for (let n = rank - 1; n >= 0; --n) {
					if (skip[n] > 0) { this.byte(0xF0 + n); this.int(BigInt(skip[n])); skip[n] = 0; }
				}
				if (text) { this.byte(0xD8); this.str(String(data[i])); } else { this.int(BigInt(data[i] as number | string)); }
				used.fill(true);
			}
			for (let n = 1; n < rank; ++n) {
				if ((i + 1) % unit[n] === 0) { this.close(n, skip, used); }
			}
		}
		// 最後の値がある行と面を閉じる
		for (let n = 1; n < rank; ++n) { if (end % unit[n] !== 0) { this.close(n, skip, used); } }
		this.byte(0xFF);
	}
	/** n段目の区切り。中身があれば終わりの印を書き、空なら数だけ数える */
	private close(n: number, skip: number[], used: boolean[]): void {
		skip[n - 1] = 0;
		if (used[n]) { this.byte(0xDF + n); used[n] = false; } else { skip[n] += 1; }
	}
	public bytes(): Uint8Array<ArrayBuffer> { return this.buf.slice(0, this.at); }
}
const isEmpty = (v: unknown) => v === undefined || v === "" || v === 0 || v === "0";

/** 本家と同じ並びで書く。元のファイルにある変数の順序もそのまま保つ */
export function writeSave(save: SaveFile<Shaped>): Uint8Array<ArrayBuffer> {
	const w = new Writer();
	w.i64(MAGIC);
	w.i32(1808);
	w.i32(0);
	w.byte(KINDS.indexOf(save.kind));
	w.i64(BigInt(save.code));
	w.i64(BigInt(save.version));
	w.str(save.text);
	if (save.charas) {
		w.i64(BigInt(save.charas.length));
		for (const c of save.charas) {
			const all = Object.entries(c);
			for (const [n, v] of all) { if (!v.user) { w.variable(n, v); } }
			const user = all.filter(([, v]) => v.user);
			if (user.length > 0) { w.byte(SEPARATOR); }
			for (const [n, v] of user) { w.variable(n, v); }
			w.byte(EOC);
		}
	}
	if (save.kind !== "chara") { for (const [n, v] of Object.entries(save.vars)) { w.variable(n, v); } }
	// 新しい版はこの後にMAPなどと2つ目のEOFを書くが、無くても読める。古い版の書き方に合わせる
	w.byte(EOF);
	return w.bytes();
}
