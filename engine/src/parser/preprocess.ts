import type {Line} from "../error";

const ID = /^[^\s　+\-*/%=!<>|&^~?#(){}\[\].,:$\\'"@;]+/;
/** 行頭の命令名(大文字)。なければ空文字 */
export function commandName(text: string): string {
	return ID.exec(text)?.[0].toUpperCase() ?? "";
}

/** 引数を文字列としてそのまま受け取るため、行中の ; をコメントにしない命令 */
const RAW = /^(?:PRINT(?:SINGLE)?V[KD]?[LWN]?|HTML_PRINT|(?:DEBUG)?PRINT(?:SINGLE)?(?:PLAIN)?(?:FORM)?(?:C|LC)?[KD]?[LWN]?|DATA|DATAFORM|DRAWLINEFORM|CUSTOMDRAWLINE|STRLEN|STRLENU|STRLENFORM|STRLENFORMU|THROW|REUSELASTLINE|PUTFORM|ENCODETOUNI|INPUTS|ONEINPUTS)$/;

export function stripComment(text: string): string {
	let quote = false;
	for (let i = 0; i < text.length; ++i) {
		const c = text[i];
		if (c === "\\") { ++i; } else if (c === "\"") { quote = !quote; } else if (c === ";" && !quote) { return text.slice(0, i); }
	}
	// 引用符が閉じていない行は、単純に最初の ; で切る
	return quote ? text.replace(/;.*$/, "") : text;
}

export function preprocess(file: string, raw: string, macros: Set<string>, rename: Map<string, string>): Line[] {
	const result: Line[] = [];
	const cond: Array<{active: boolean; done: boolean; parent: boolean}> = [];
	let skip = false;
	let joining: {line: number; parts: string[]} | null = null;
	const src = raw.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);

	for (let no = 0; no < src.length; ++no) {
		let text = src[no].replace(/^[\s　]+/, "");
		if (text.startsWith(";!;")) { text = text.slice(3).replace(/^[\s　]+/, ""); }
		if (text === "" || text[0] === ";") { continue; }

		if (joining != null) {
			if (text[0] === "}") {
				push(joining.line, joining.parts.join(" "));
				joining = null;
			} else {
				joining.parts.push(text.replace(/[\s　]+$/, ""));
			}
			continue;
		}

		// 行頭が[ならすべてプリプロセッサ行。]より後ろは無視し、知らない名前の行は読み飛ばす
		const directive = /^\[(?!\[)[\s　]*([^\s　\[\]]*)[\s　]*([^\s　\]]*)/.exec(text);
		if (directive != null) {
			const name = directive[1].toUpperCase();
			const arg = directive[2] ?? "";
			const active = cond.length === 0 || cond[cond.length - 1].active;
			const top = cond[cond.length - 1] as typeof cond[number] | undefined;
			if (skip && name !== "SKIPEND") { continue; }
			switch (name) {
				case "SKIPSTART": skip = true; continue;
				case "SKIPEND": skip = false; continue;
				case "IF": case "IF_DEBUG": case "IF_NDEBUG": {
					const ok = name === "IF" ? macros.has(arg.toUpperCase()) : name === "IF_NDEBUG";
					cond.push({active: active && ok, done: ok, parent: active});
					continue;
				}
				case "ELSEIF": case "ELSE":
					if (top != null) {
						const ok = !top.done && (name === "ELSE" || macros.has(arg.toUpperCase()));
						top.active = top.parent && ok;
						top.done = top.done || ok;
					}
					continue;
				case "ENDIF": cond.pop(); continue;
				default: continue;
			}
		}
		if (skip || (cond.length > 0 && !cond[cond.length - 1].active)) { continue; }
		if (text[0] === "{" && /^\{[\s　]*(?:;.*)?$/.test(text)) { joining = {line: no, parts: []}; continue; }
		push(no, text);
	}
	return result;

	function push(line: number, text: string) {
		if (rename.size > 0 && text.includes("[[")) {
			text = text.replace(/\[\[([^\]]+)\]\]/g, (all, key: string) => rename.get(key.trim()) ?? all);
		}
		const name = commandName(text);
		if (!RAW.test(name)) {
			const isBlock = name !== "" || text[0] === "@" || text[0] === "$" || text[0] === "#";
			// 文字列代入 `X = a;b` の ; は文字列の一部なので残す
			const isAssign = name !== "" && /^[\s　]*(?:[:=]|[+\-*/%&|^']=)/.test(text.slice(name.length));
			if (isBlock && !isAssign) { text = stripComment(text).replace(/[\s　]+$/, ""); }
		}
		if (text !== "") { result.push({file, line, text}); }
	}
}
