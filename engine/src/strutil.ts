/** Shift_JISでのバイト数(=半角換算の表示幅) */
export function byteLen(s: string): number {
	let n = 0;
	for (let i = 0; i < s.length; ++i) {
		const c = s.charCodeAt(i);
		n += c < 0x80 || (c >= 0xFF61 && c <= 0xFF9F) ? 1 : 2;
	}
	return n;
}

/** バイト位置 -> 文字位置。文字の途中なら次の文字へ進める */
export function byteToIndex(s: string, bytes: number): number {
	let n = 0;
	let i = 0;
	while (i < s.length && n < bytes) { n += byteLen(s[i]); ++i; }
	return i;
}

export function subBytes(s: string, start: number, length: number): string {
	if (start < 0) { start = 0; }
	const from = byteToIndex(s, start);
	if (length < 0) { return s.slice(from); }
	let n = 0;
	let i = from;
	while (i < s.length && n < length) { n += byteLen(s[i]); ++i; }
	return s.slice(from, i);
}

export function padWidth(s: string, width: number, left: boolean): string {
	const pad = width - byteLen(s);
	return pad <= 0 ? s : left ? s + " ".repeat(pad) : " ".repeat(pad) + s;
}

/** Emueraの整数リテラル。読めた文字数と値を返す */
const INT = /[+-]?(?:0[xX][0-9a-fA-F]+|0[bB][01]+|[0-9]+(?:[pPeE][0-9]+)?)/y;
export function readInt(s: string, pos: number): [bigint, number] | null {
	INT.lastIndex = pos;
	const m = INT.exec(s);
	if (m == null) { return null; }
	let t = m[0];
	const neg = t[0] === "-";
	if (neg || t[0] === "+") { t = t.slice(1); }
	let v: bigint;
	const exp = /^([0-9]+)([pPeE])([0-9]+)$/.exec(t);
	if (exp) {
		v = BigInt(exp[1]) * (/p/i.test(exp[2]) ? 2n : 10n) ** BigInt(exp[3]);
	} else {
		v = BigInt(t);
	}
	return [neg ? -v : v, INT.lastIndex];
}

/** TOINT / ISNUMERIC と同じ規則。数値でなければ null */
export function strToInt(s: string): bigint | null {
	if (!/^[+-]?[0-9]/.test(s)) { return null; }
	const r = readInt(s, 0);
	return r != null && /^(\.[0-9]*)?$/.test(s.slice(r[1])) ? r[0] : null;
}

const HALF = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝｧｨｩｪｫｬｭｮｯｰ｡｢｣､･";
const FULL = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲンァィゥェォャュョッー。「」、・";
export function toHalf(s: string): string {
	return s.normalize("NFC").replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
		.replace(/　/g, " ")
		.replace(/[ァ-ヶー。「」、・]/g, (c) => {
			const d = c.normalize("NFD");
			const i = FULL.indexOf(d[0]);
			return i < 0 ? c : HALF[i] + (d[1] === "\u3099" ? "ﾞ" : d[1] === "\u309A" ? "ﾟ" : "");
		});
}
export function toFull(s: string): string {
	return s.replace(/[｡-ﾟ]+/g, (k) => k.normalize("NFKC"))
		.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xFEE0))
		.replace(/ /g, "　");
}
