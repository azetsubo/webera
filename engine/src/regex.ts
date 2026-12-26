import {fail} from "./error";

// ゲームの正規表現は.NETの書き方なので、ブラウザの正規表現に直してから使う。
// 1文字の数え方を.NETと同じ(UTF-16単位)にするため、uフラグは付けない。

/** 条件に合う文字を、文字クラスの中に書ける範囲の並びにする */
function ranges(test: (c: string) => boolean, invert = false): string {
	const hex = (n: number) => "\\u" + n.toString(16).padStart(4, "0");
	let out = "";
	let from = -1;
	for (let i = 0; i <= 0x10000; ++i) {
		const hit = i < 0x10000 && test(String.fromCharCode(i)) !== invert;
		if (hit && from < 0) { from = i; }
		if (!hit && from >= 0) { out += hex(from) + (i - 1 > from ? "-" + hex(i - 1) : ""); from = -1; }
	}
	return out;
}
const memo = new Map<string, string>();
function set(key: string, make: () => string): string {
	let v = memo.get(key);
	if (v === undefined) { memo.set(key, v = make()); }
	return v;
}
/** .NETの\wは日本語も含む。範囲が多いと遅いので、ラテン・ギリシャ・キリル文字、日中韓の文字、全角と半角カナだけを見る */
const isWord = (c: string) => /[\0-\u052f\u3000-\u30ff\u31f0-\u31ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/.test(c) && /[\p{L}\p{Mn}\p{Nd}\p{Pc}]/u.test(c);
const isDigit = (c: string) => /[0-9０-９]/.test(c);
const word = (not = false) => set("w" + not, () => ranges(isWord, not));
const digit = (not = false) => set("d" + not, () => ranges(isDigit, not));
const BLOCK: Record<string, string> = {
	IsHiragana: "\\u3040-\\u309f", IsKatakana: "\\u30a0-\\u30ff", IsCJKUnifiedIdeographs: "\\u4e00-\\u9fff", IsBasicLatin: "\\u0000-\\u007f",
};
function property(name: string, not: boolean): string {
	return set((not ? "P" : "p") + name, () => {
		const re = BLOCK[name] !== undefined ? new RegExp(`[${BLOCK[name]}]`) : new RegExp(`\\p{${name}}`, "u");
		return ranges((c) => re.test(c), not);
	});
}

/** .NETの正規表現を、ブラウザの正規表現とフラグに変換する */
export function translate(source: string): {source: string; flags: string} {
	const flags = new Set<string>();
	let out = "";
	let inClass = false;
	for (let i = 0; i < source.length; ++i) {
		const c = source[i];
		if (c === "\\") {
			const n = source[++i];
			if (n === undefined) { return fail("末尾に\\があります"); }
			const p = n === "p" || n === "P" ? /^\{([^}]+)\}/.exec(source.slice(i + 1)) : null;
			const members = n === "w" || n === "W" ? word(n === "W") : n === "d" || n === "D" ? digit(n === "D") : p ? property(p[1], n === "P") : null;
			if (p) { i += p[0].length; }
			if (members !== null) { out += inClass ? members : `[${members}]`; continue; }
			if (!inClass) {
				const w = `[${n === "b" || n === "B" ? word() : ""}]`;
				// 隣がただの文字と分かっていれば、反対側だけ調べればよい
				const next = source[i + 1] ?? "";
				if (n === "b" && isWord(next) && !/[?*{]/.test(source[i + 2] ?? "")) { out += `(?<!${w})`; continue; }
				if (n === "b") { out += `(?:(?<=${w})(?!${w})|(?<!${w})(?=${w}))`; continue; }
				if (n === "B") { out += `(?:(?<=${w})(?=${w})|(?<!${w})(?!${w}))`; continue; }
				if (n === "A") { out += "(?<![^])"; continue; }
				if (n === "z") { out += "(?![^])"; continue; }
				if (n === "Z") { out += "(?=\\n?(?![^]))"; continue; }
			}
			out += n === "a" ? "\\x07" : n === "e" ? "\\x1b" : c + n;
			continue;
		}
		if (inClass) { inClass = c !== "]"; out += c; continue; }
		if (c === "[") {
			inClass = true;
			// 先頭の ] は.NETではただの文字
			const m = /^\[(\^?)(\]?)/.exec(source.slice(i))!;
			out += "[" + m[1] + (m[2] ? "\\]" : "");
			i += m[0].length - 1;
			continue;
		}
		if (c === "(" && source[i + 1] === "?") {
			const rest = source.slice(i);
			// (?i) のような指定。途中に書かれていても全体に効かせる
			const opt = /^\(\?([imsn]*)(?:-[imsn]+)?\)/.exec(rest);
			if (opt) { for (const f of opt[1]) { if (f !== "n") { flags.add(f); } } i += opt[0].length - 1; continue; }
			const comment = /^\(\?#[^)]*\)/.exec(rest);
			if (comment) { i += comment[0].length - 1; continue; }
			if (rest.startsWith("(?>")) { out += "(?:"; i += 2; continue; }
		}
		out += c;
	}
	return {source: out, flags: [...flags].join("")};
}

const cache = new Map<string, RegExp>();
export function regex(source: string, flags = ""): RegExp {
	const key = flags + "/" + source;
	let r = cache.get(key);
	if (!r) {
		try {
			const t = translate(source);
			r = new RegExp(t.source, flags + t.flags);
		} catch { return fail(`正規表現"${source}"が正しくありません`); }
		if (cache.size > 500) { cache.clear(); }
		cache.set(key, r);
	}
	r.lastIndex = 0;
	return r;
}
