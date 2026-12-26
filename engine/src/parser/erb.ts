import {fail, type Line} from "../error";
import type Statement from "../statement";
import {Assign, blocks, commands, ErrorStatement} from "../statement/commands";
import Thunk from "../thunk";
import Fn from "../fn";
import ExprParser from "./expr";
import {commandName} from "./preprocess";

export type Terminator = {name: string; arg: string; line: Line};

/** ブロック構文の解析位置 */
export class Cursor {
	public i = 0;
	public constructor(public lines: Line[], public head: Line) {}

	/** 終端命令のいずれかが現れるまで読み、終端も消費する */
	public block(...ends: string[]): [Thunk, Terminator] {
		const st: Statement[] = [];
		const labels: Array<[string, number]> = [];
		const nested: Array<[Thunk, number]> = [];
		while (this.i < this.lines.length) {
			const line = this.lines[this.i];
			if (line.text[0] === "$") {
				labels.push([line.text.slice(1).trim().toUpperCase(), st.length]);
				this.i += 1;
				continue;
			}
			const name = commandName(line.text);
			if (ends.includes(name)) {
				this.i += 1;
				return [new Thunk(st, labels, nested), {name, arg: line.text.slice(name.length), line}];
			}
			const s = this.statement();
			for (const t of (s as {blocks?: Thunk[]}).blocks ?? []) { nested.push([t, st.length]); }
			st.push(s);
		}
		if (ends.length > 0) { fail(`${ends.join("/")}がありません`); }
		return [new Thunk(st, labels, nested), {name: "", arg: "", line: this.head}];
	}

	public statement(): Statement {
		const line = this.lines[this.i];
		if (line === undefined) { fail("SIFの次の行がありません"); }
		this.i += 1;
		const name = commandName(line.text);
		const save = this.i;
		try {
			const arg = line.text.slice(name.length);
			const block = blocks.get(name);
			if (block !== undefined) { return block(line, arg, this); }
			const command = commands.get(name);
			// 命令名の後に空白があれば、続きが : や = でも命令として扱うのがEmueraの仕様
			if (command !== undefined && !/^(?:=(?!=)|[+\-*/%&|^']=|:)/.test(arg)) { return command(line, arg); }
			return new Assign(line);
		} catch (e) {
			this.i = save;
			return new ErrorStatement(line, (e as Error).message);
		}
	}
}

export function parseThunk(lines: Line[], head: Line): Thunk {
	return new Cursor(lines, head).block()[0];
}

/** 関数単位に分割する。本体の解析は Fn.thunk で遅延実行する */
export default function parseERB(lines: Line[], onError: (l: Line, message: string) => void): Fn[] {
	const result: Fn[] = [];
	let i = 0;
	while (i < lines.length && lines[i].text[0] !== "@") { ++i; }
	while (i < lines.length) {
		const head = lines[i++];
		const prop: Line[] = [];
		const body: Line[] = [];
		while (i < lines.length && lines[i].text[0] !== "@") {
			(lines[i].text[0] === "#" ? prop : body).push(lines[i]);
			++i;
		}
		try {
			const p = new ExprParser(head.text.slice(1));
			const name = p.ident() ?? fail("関数名がありません");
			result.push(new Fn(name.toUpperCase(), head, prop, body, onError));
		} catch (e) {
			onError(head, (e as Error).message);
		}
	}
	return result;
}
