import {fail} from "../error";
import {Binary, Call, Const, type Expr, Form, type FormPart, IncDec, Ternary, Unary, Variable} from "../expr";
import {readInt} from "../strutil";

export const ID_CHARS = "[^\\s+\\-*/%=!<>|&^~?#(){}\\[\\].,:$\\\\'\"@;]";
const ID = new RegExp(ID_CHARS + "+", "y");
const WS = /[\s　]*/y;
const NUM = /0[xX][0-9a-fA-F]+|0[bB][01]+|[0-9]+(?:[pPeE][0-9]+)?/y;
const OPS = /<<|>>|<=|>=|==|!=|&&|\|\||\^\^|!&|!\||[+\-*/%<>&|^=]/y;
const PREC: Record<string, number> = {
	"*": 7, "/": 7, "%": 7, "+": 6, "-": 6, "<<": 5, ">>": 5,
	"<": 4, "<=": 4, ">": 4, ">=": 4, "==": 3, "!=": 3, "=": 3,
	"&": 2, "|": 2, "^": 2, "&&": 1, "||": 1, "^^": 1, "!&": 1, "!|": 1,
};
const ASSIGN = /==|\+\+|--|'=|<<=|>>=|[*/%+\-&|^]?=/y;
const TRIPLE: Record<string, () => Expr> = {
	"***": () => new Variable("NAME", [new Variable("TARGET", [])]),
	"+++": () => new Variable("CALLNAME", [new Variable("MASTER", [])]),
	"===": () => new Variable("CALLNAME", [new Variable("PLAYER", [])]),
	"///": () => new Variable("NAME", [new Variable("ASSI", [])]),
	"$$$": () => new Variable("CALLNAME", [new Variable("TARGET", [])]),
};

/** #DEFINE の中身。パーサーが識別子を読んだ時に展開する */
export const macros = new Map<string, string>();
export const parserOption = {ignoreTriple: false, noRename: ""};

type Ctx = {noEqual?: boolean; percent?: boolean; noTernary?: boolean};

export default class ExprParser {
	public i = 0;
	private depth = 0;
	public constructor(public s: string) {}

	public ws(): void { WS.lastIndex = this.i; WS.exec(this.s); this.i = WS.lastIndex; }
	public eof(): boolean { this.ws(); return this.i >= this.s.length || this.s[this.i] === ";"; }
	public eat(t: string): boolean {
		this.ws();
		if (!this.s.startsWith(t, this.i)) { return false; }
		this.i += t.length;
		return true;
	}
	public need(t: string): void {
		if (!this.eat(t)) { fail(`"${t}"が必要です: ${this.s.slice(this.i, this.i + 20) || "(行末)"}`); }
	}
	private re(r: RegExp): string | null {
		r.lastIndex = this.i;
		const m = r.exec(this.s);
		if (m == null) { return null; }
		this.i = r.lastIndex;
		return m[0];
	}

	/** マクロを展開しながら識別子を読む */
	public ident(): string | null {
		for (;;) {
			this.ws();
			const start = this.i;
			const id = this.re(ID);
			if (id == null) { return null; }
			const body = macros.size > 0 ? macros.get(id.toUpperCase()) : undefined;
			if (body === undefined) { return id; }
			if (++this.depth > 100) { fail(`マクロ${id}の展開が深すぎます`); }
			this.s = this.s.slice(0, start) + body + this.s.slice(this.i);
			this.i = start;
			this.ws();
			ID.lastIndex = this.i;
			if (!ID.test(this.s) || /[0-9]/.test(this.s[this.i])) { return null; }
		}
	}

	public expr(ctx: Ctx = {}): Expr {
		const cond = this.binary(1, ctx);
		if (ctx.noTernary) { return cond; }
		this.ws();
		if (this.s[this.i] !== "?") { return cond; }
		this.i += 1;
		const left = this.expr(ctx);
		this.need("#");
		return new Ternary(cond, left, this.expr(ctx));
	}

	private binary(min: number, ctx: Ctx): Expr {
		let left = this.unary(ctx);
		for (;;) {
			this.ws();
			const start = this.i;
			const op = this.re(OPS);
			if (op == null) { return left; }
			const prec = PREC[op];
			if (prec < min || (op === "%" && ctx.percent) || (op === "=" && ctx.noEqual)) { this.i = start; return left; }
			left = new Binary(op === "=" ? "==" : op, left, this.binary(prec + 1, ctx));
		}
	}

	private unary(ctx: Ctx): Expr {
		this.ws();
		const c = this.s[this.i];
		const two = this.s.substr(this.i, 2);
		if (two === "++" || two === "--") {
			this.i += 2;
			const v = this.primary(false); // ++(LOCAL:1) のように括弧で囲んでもよい
			if (!(v instanceof Variable)) { return fail(`${two}の後には変数が必要です`); }
			return new IncDec(v, two === "++" ? 1n : -1n, false);
		}
		if (c === "-" || c === "+" || c === "!" || c === "~") {
			this.i += 1;
			const e = this.unary(ctx);
			return c === "-" && e instanceof Const && typeof e.value === "bigint" ?
				new Const(-e.value) : new Unary(c, e);
		}
		return this.primary(false);
	}

	private primary(isIndex: boolean): Expr {
		this.ws();
		const c = this.s[this.i];
		if (c === undefined || c === ";") { return fail("式が途中で終わっています"); }
		if (c === "(") {
			this.i += 1;
			const e = this.expr();
			this.need(")");
			return !isIndex && e instanceof Variable ? this.postfix(e) : e;
		}
		if (c === "\"") { return new Const(this.str()); }
		if (c === "@" && this.s[this.i + 1] === "\"") {
			this.i += 2;
			const f = this.form("\"");
			this.need("\"");
			return f;
		}
		if (c === "\\" && this.s[this.i + 1] === "@") { this.i += 2; return this.yenAt(); }
		if (c >= "0" && c <= "9") {
			const start = this.i;
			const num = this.re(NUM)!;
			ID.lastIndex = this.i;
			if (!ID.test(this.s)) { return new Const(readInt(num, 0)![0]); }
			this.i = start; // "1日目" のような名前
		}
		const id = this.ident();
		if (id == null) {
			if (this.i < this.s.length && /[0-9("@+\-!~]/.test(this.s[this.i])) { return this.unary({}); }
			const name = /^\[\[[^\]]+\]\]/.exec(this.s.slice(this.i));
			if (name) { fail(`${name[0]}を置き換えられません(${parserOption.noRename})`); }
			return fail(`式として解釈できません: ${this.s.slice(this.i, this.i + 20)}`);
		}
		this.ws();
		if (this.s[this.i] === "(") {
			this.i += 1;
			return new Call(id, this.args(")"));
		}
		const v = this.varTail(id, isIndex);
		return isIndex ? v : this.postfix(v);
	}
	private postfix(v: Variable): Expr {
		this.ws();
		const two = this.s.substr(this.i, 2);
		if (two !== "++" && two !== "--") { return v; }
		this.i += 2;
		return new IncDec(v, two === "++" ? 1n : -1n, true);
	}

	private varTail(id: string, isIndex: boolean): Variable {
		let scope: string | undefined;
		if (this.s[this.i] === "@" && this.s[this.i + 1] !== "\"") {
			this.i += 1;
			scope = this.ident() ?? fail("@の後に関数名がありません");
		}
		const index: Expr[] = [];
		if (!isIndex) {
			for (;;) {
				const save = this.i;
				if (!this.eat(":")) { this.i = save; break; }
				this.ws();
				const c = this.s[this.i];
				index.push(c === "-" || c === "+" || c === "!" || c === "~" ? this.unary({}) : this.primary(true));
			}
		}
		this.ws();
		return new Variable(id, index, scope);
	}

	public variable(): Variable {
		const id = this.ident();
		return id == null ? fail(`変数名が必要です: ${this.s.slice(this.i, this.i + 20)}`) : this.varTail(id, false);
	}

	private str(): string {
		this.i += 1;
		let out = "";
		for (;;) {
			const c = this.s[this.i++];
			if (c === undefined) { return fail("文字列が\"で閉じられていません"); }
			if (c === "\"") { return out; }
			out += c === "\\" ? this.escape() : c;
		}
	}

	private escape(): string {
		const c = this.s[this.i++];
		switch (c) {
			case undefined: return "";
			case "s": return " ";
			case "S": return "　";
			case "t": return "\t";
			case "n": return "\n";
			default: return c;
		}
	}

	/** カンマ区切りの引数。省略された引数は undefined */
	/** printV: PRINTVとHTML_PRINTでは、' から次のコンマまでが文字列になる */
	public args(end?: string, printV = false): Array<Expr | undefined> {
		const out: Array<Expr | undefined> = [];
		const closed = () => end != null ? this.eat(end) : this.eof();
		if (closed()) { return out; }
		for (;;) {
			this.ws();
			if (this.s[this.i] === ",") { out.push(undefined); this.i += 1; if (closed()) { return out; } continue; }
			out.push(printV && this.s[this.i] === "'" ? this.bareString() : this.expr());
			if (closed()) { return out; }
			this.need(",");
			if (closed()) { return out; }
		}
	}

	private bareString(): Const {
		let text = "";
		for (this.i += 1; this.i < this.s.length && this.s[this.i] !== ","; ++this.i) {
			let c = this.s[this.i];
			if (c === "\\") {
				this.i += 1;
				if (this.i >= this.s.length) { fail("\\の後に文字がありません"); }
				c = this.s[this.i];
				c = ({s: " ", S: "　", t: "\t", n: "\n"} as Record<string, string>)[c] ?? c;
			}
			text += c;
		}
		return new Const(text);
	}

	private yenAt(): Expr {
		const cond = this.expr({noTernary: true});
		this.need("?");
		const left = this.form("#", true);
		let right = new Form([]);
		if (this.s[this.i] === "#") { this.i += 1; right = this.form("@", true); }
		if (!this.s.startsWith("\\@", this.i)) { fail("\\@が閉じられていません"); }
		this.i += 2;
		return new Ternary(cond, left, right);
	}

	/** 書式付文字列。endは終端文字の集合("@"は \@ を表す) */
	public form(end = "", trim = false): Form {
		const parts: FormPart[] = [];
		let buf = "";
		const push = (p: Exclude<FormPart, string>) => { if (buf) { parts.push(buf); buf = ""; } parts.push(p); };
		const width = (close: string, percent: boolean) => {
			const p: Exclude<FormPart, string> = {value: this.expr({percent})};
			if (this.eat(",")) {
				this.ws();
				if (this.s[this.i] !== "," && this.s[this.i] !== close) { p.width = this.expr({percent}); }
				if (this.eat(",")) { p.left = (this.ident() ?? "").toUpperCase() === "LEFT"; }
			}
			this.need(close);
			push(p);
		};
		for (;;) {
			const c = this.s[this.i];
			if (c === undefined || (end !== "" && c !== "@" && end.includes(c))) { break; }
			if (c === "%") { this.i += 1; width("%", true); continue; }
			if (c === "{") { this.i += 1; width("}", false); continue; }
			if (c === "\\") {
				if (this.s[this.i + 1] === "@") {
					if (end === "#" || end === "@") { break; }
					this.i += 2;
					push({value: this.yenAt()});
					continue;
				}
				this.i += 1;
				buf += this.escape();
				continue;
			}
			if (!parserOption.ignoreTriple && TRIPLE[c + c + c] !== undefined && this.s.startsWith(c + c + c, this.i)) {
				this.i += 3;
				push({value: TRIPLE[c + c + c]()});
				continue;
			}
			buf += c;
			this.i += 1;
		}
		if (buf) { parts.push(buf); }
		if (trim) {
			const last = parts.length - 1;
			if (typeof parts[0] === "string") { parts[0] = parts[0].replace(/^[\s　]+/, ""); }
			if (typeof parts[last] === "string") { parts[last] = (parts[last] as string).replace(/[\s　]+$/, ""); }
		}
		return new Form(parts);
	}

	public assignOp(): string | null {
		this.ws();
		const op = this.re(ASSIGN);
		return op === "==" ? "=" : op; // 誤記の"=="も代入とみなすのがEmueraの仕様
	}
	public rest(): string { return this.s.slice(this.i); }
	public end(): void { if (!this.eof()) { fail(`余分な文字があります: ${this.rest()}`); } }
}

export function parseArgs(text: string): Array<Expr | undefined> {
	return new ExprParser(text).args();
}
export function parsePrintV(text: string): Array<Expr | undefined> {
	return new ExprParser(text).args(undefined, true);
}
export function parseForm(text: string): Form {
	return new ExprParser(text).form();
}
