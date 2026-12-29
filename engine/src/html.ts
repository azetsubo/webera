import {fail} from "./error";
import type {Piece, Style} from "./statement";

export function unescapeHtml(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, k: string) => {
		switch (k.toLowerCase()) {
			case "amp": return "&"; case "lt": return "<"; case "gt": return ">";
			case "quot": return "\""; case "apos": return "'"; case "nbsp": return " ";
		}
		if (k[0] !== "#") { return all; }
		const n = /^#x/i.test(k) ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
		return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
	});
}
export function escapeHtml(s: string): string {
	return s.replace(/[&<>"']/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;"}[c]!));
}
export const plainText = (s: string) => unescapeHtml(s.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, ""));

const NAMED: Record<string, string> = {
	black: "000000", white: "FFFFFF", red: "FF0000", lime: "00FF00", green: "008000", blue: "0000FF",
	yellow: "FFFF00", cyan: "00FFFF", aqua: "00FFFF", magenta: "FF00FF", fuchsia: "FF00FF", gray: "808080",
	silver: "C0C0C0", lightgray: "D3D3D3", darkgray: "A9A9A9", dimgray: "696969", maroon: "800000", olive: "808000",
	navy: "000080", purple: "800080", teal: "008080", orange: "FFA500", pink: "FFC0CB", hotpink: "FF69B4",
	deeppink: "FF1493", lightpink: "FFB6C1", gold: "FFD700", khaki: "F0E68C", violet: "EE82EE", plum: "DDA0DD",
	orchid: "DA70D6", indigo: "4B0082", crimson: "DC143C", tomato: "FF6347", coral: "FF7F50", salmon: "FA8072",
	lightsalmon: "FFA07A", darkorange: "FF8C00", brown: "A52A2A", chocolate: "D2691E", tan: "D2B48C",
	wheat: "F5DEB3", beige: "F5F5DC", ivory: "FFFFF0", snow: "FFFAFA", lavender: "E6E6FA", skyblue: "87CEEB",
	lightskyblue: "87CEFA", deepskyblue: "00BFFF", dodgerblue: "1E90FF", royalblue: "4169E1", steelblue: "4682B4",
	lightblue: "ADD8E6", powderblue: "B0E0E6", cornflowerblue: "6495ED", mediumblue: "0000CD", darkblue: "00008B",
	midnightblue: "191970", slateblue: "6A5ACD", turquoise: "40E0D0", lightcyan: "E0FFFF", palegreen: "98FB98",
	lightgreen: "90EE90", springgreen: "00FF7F", limegreen: "32CD32", forestgreen: "228B22", seagreen: "2E8B57",
	darkgreen: "006400", greenyellow: "ADFF2F", yellowgreen: "9ACD32", aquamarine: "7FFFD4", darkred: "8B0000",
	firebrick: "B22222", indianred: "CD5C5C", mediumorchid: "BA55D3", darkviolet: "9400D3", blueviolet: "8A2BE2",
	mediumpurple: "9370DB", palevioletred: "DB7093", rosybrown: "BC8F8F", sandybrown: "F4A460", slategray: "708090",
	lightyellow: "FFFFE0", lemonchiffon: "FFFACD", moccasin: "FFE4B5", peachpuff: "FFDAB9", mistyrose: "FFE4E1",
	gainsboro: "DCDCDC", whitesmoke: "F5F5F5", darkkhaki: "BDB76B", darkmagenta: "8B008B", darkcyan: "008B8B",
	darkslateblue: "483D8B", darkslategray: "2F4F4F", darkgoldenrod: "B8860B", goldenrod: "DAA520", peru: "CD853F",
	sienna: "A0522D", saddlebrown: "8B4513", thistle: "D8BFD8", linen: "FAF0E6", azure: "F0FFFF", mintcream: "F5FFFA",
	honeydew: "F0FFF0", aliceblue: "F0F8FF", ghostwhite: "F8F8FF", seashell: "FFF5EE", oldlace: "FDF5E6",
	cornsilk: "FFF8DC", bisque: "FFE4C4", blanchedalmond: "FFEBCD", papayawhip: "FFEFD5", navajowhite: "FFDEAD",
	antiquewhite: "FAEBD7", floralwhite: "FFFAF0", lavenderblush: "FFF0F5", chartreuse: "7FFF00", lawngreen: "7CFC00",
	olivedrab: "6B8E23", darkolivegreen: "556B2F", darkseagreen: "8FBC8F", mediumseagreen: "3CB371",
	lightseagreen: "20B2AA", mediumspringgreen: "00FA9A", mediumaquamarine: "66CDAA", mediumturquoise: "48D1CC",
	darkturquoise: "00CED1", paleturquoise: "AFEEEE", cadetblue: "5F9EA0", lightsteelblue: "B0C4DE",
	lightslategray: "778899", mediumslateblue: "7B68EE", mediumvioletred: "C71585", orangered: "FF4500",
	burlywood: "DEB887", lightcoral: "F08080", darksalmon: "E9967A", palegoldenrod: "EEE8AA",
	lightgoldenrodyellow: "FAFAD2", darkorchid: "9932CC",
};
export function colorByName(name: string): string | null { return NAMED[name.toLowerCase()] ?? null; }

/** 本家は「#」の後を.NETの16進変換に渡すので、「#0x888888」も読める */
function color(v: string): string {
	const m = /^#(?:0x)?0*([0-9a-f]{1,6})$/i.exec(v.trim());
	return m ? m[1].toUpperCase().padStart(6, "0") : colorByName(v.trim()) ?? fail(`HTML_PRINT: 色"${v}"を解釈できません`);
}

export type HtmlLine = {align: "LEFT" | "CENTER" | "RIGHT"; pieces: Piece[]};

type Tag = {end: boolean; tag: string; attr: Record<string, string | undefined>};
const ESCAPED: Record<string, string> = {s: " ", S: "　", t: "\t", n: "\n", "\n": ""};

/**
 * 文字列とタグに分ける。本家はタグの中を字句解析で読むので、属性の間に空白はなくてもよく、
 * 属性値の中では\によるエスケープが働き、>も書ける。
 */
function* tokens(html: string): Generator<string | Tag> {
	let i = 0;
	const eat = (re: RegExp): RegExpExecArray | null => {
		re.lastIndex = i;
		const m = re.exec(html);
		if (m) { i = re.lastIndex; }
		return m;
	};
	while (i < html.length) {
		const text = eat(/[^<]+/y);
		if (text) { yield text[0]; continue; }
		const start = i++;
		const bad = () => fail(`HTML_PRINT: タグの書式が正しくありません: ${html.slice(start, start + 80)}`);
		const close = eat(/\/([^>]*)>/y);
		if (close) { yield {end: true, tag: close[1].trim().toLowerCase(), attr: {}}; continue; }
		const NAME = /[^\s.+\-*/%=!<>|&^~?#)}\],:({[$\\'"@;]+/y;
		const tag = eat(NAME)?.[0].toLowerCase() ?? bad();
		const attr: Tag["attr"] = {};
		while (!eat(/\s*\/?>/y)) {
			eat(/\s+/y);
			const name = eat(NAME)?.[0].toLowerCase() ?? bad();
			const value = eat(/\s*=\s*(?:'((?:[^'\\]|\\[\s\S])*)'|"((?:[^"\\]|\\[\s\S])*)")/y) ?? bad();
			attr[name] = unescapeHtml((value[1] ?? value[2]).replace(/\\([\s\S])/g, (_, c: string) => ESCAPED[c] ?? c));
		}
		yield {end: false, tag, attr};
	}
}

/** HTML_PRINTの書式を行と断片に変換する */
export function parseHtml(html: string, base: Style, newButton: () => number): HtmlLine[] {
	const lines: HtmlLine[] = [];
	let align: HtmlLine["align"] = "LEFT";
	let pieces: Piece[] = [];
	const styles: Style[] = [base];
	let button: Partial<Piece> = {};
	const flush = () => { lines.push({align, pieces}); pieces = []; };
	const style = () => styles[styles.length - 1];
	const size = (v: string | undefined) => v === undefined ? undefined : /px$/i.test(v) ?
		Math.round(parseInt(v) * 100 / 18) : parseInt(v) || 0;

	for (const t of tokens(html.replace(/<!--[\s\S]*?-->/g, ""))) {
		if (typeof t === "string") {
			for (const [i, line] of t.split(/\r\n|\n/).entries()) {
				if (i > 0) { flush(); }
				if (line !== "") { pieces.push({text: unescapeHtml(line), style: style(), ...button}); delete button.pos; }
			}
			continue;
		}
		const {tag, attr} = t;
		if (t.end) {
			if (/^(b|i|u|s|font)$/.test(tag) && styles.length > 1) { styles.pop(); }
			if (tag === "button" || tag === "nonbutton") { button = {}; }
			if (tag === "p") { flush(); align = "LEFT"; }
			continue;
		}
		switch (tag) {
			case "br": flush(); break;
			case "p": align = (attr.align?.toUpperCase() ?? "LEFT") as HtmlLine["align"]; break;
			case "b": styles.push({...style(), bold: true}); break;
			case "i": styles.push({...style(), italic: true}); break;
			case "u": styles.push({...style(), underline: true}); break;
			case "s": styles.push({...style(), strike: true}); break;
			case "font": styles.push({
				...style(),
				...(attr.color ? {color: color(attr.color)} : {}),
				...(attr.bcolor ? {focus: color(attr.bcolor)} : {}),
				...(attr.face ? {font: attr.face} : {}),
			}); break;
			case "button": case "nonbutton":
				button = {button: newButton(), title: attr.title, pos: size(attr.pos)};
				if (tag === "button") { button.value = attr.value ?? ""; }
				break;
			case "img":
				pieces.push({text: "", style: style(), ...button, img: {
					src: attr.src ?? "", srcb: attr.srcb, width: size(attr.width), height: size(attr.height), ypos: size(attr.ypos),
				}});
				break;
			case "shape": {
				const p = (attr.param ?? "").split(",").map((v) => size(v.trim()) ?? 0);
				const rect = attr.type?.toLowerCase() === "rect";
				pieces.push({text: "", style: attr.color ? {...style(), color: color(attr.color)} : style(), ...button, shape: rect && p.length >= 4 ?
					{type: "rect", x: p[0], y: p[1], width: p[2], height: p[3]} :
					{type: rect ? "rect" : "space", x: 0, y: 0, width: p[0] ?? 0, height: 100}});
				break;
			}
			// div, nobr, clearbutton などは配置を無視して中身だけを表示する
		}
	}
	if (pieces.length > 0 || lines.length === 0) { flush(); }
	return lines;
}
