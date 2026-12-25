import {type Expr} from "./expr";
import {fail} from "./error";
import ExprParser from "./parser/expr";
import {Cell, type Leaf, type VarType} from "./value";
import type VM from "./vm";

export type Dim = {
	name: string;
	type: VarType;
	flags: Set<string>;
	size: Array<Expr | undefined>;
	init?: Array<Expr | undefined>;
};

export type FnProperty = {
	dims: Dim[];
	order: "PRI" | "LATER" | null;
	only: boolean;
	single: boolean;
	method: VarType | null;
	localSize?: Expr;
	localsSize?: Expr;
};

const FLAG = /^(CONST|DYNAMIC|STATIC|GLOBAL|REF|SAVEDATA|CHARADATA)(?=[\s　])/i;

export function parseDim(type: VarType, text: string): Dim {
	const flags = new Set<string>();
	let rest = text.trim();
	for (let m = FLAG.exec(rest); m != null; m = FLAG.exec(rest)) {
		flags.add(m[1].toUpperCase());
		rest = rest.slice(m[0].length).trim();
	}
	const p = new ExprParser(rest);
	const name = p.ident() ?? fail("#DIMの変数名がありません");
	const size: Dim["size"] = [];
	while (p.eat(",")) {
		p.ws();
		const c = p.s[p.i];
		size.push(c === undefined || c === "," || c === "=" ? undefined : p.expr({noEqual: true}));
	}
	const init = p.eat("=") ? p.args() : undefined;
	p.end();
	return {name: name.toUpperCase(), type, flags, size, init};
}

export function buildDim(vm: VM, dim: Dim): Cell {
	const size = dim.size.filter((e) => e != null).map((e) => {
		const n = Number(e.reduce(vm));
		return n > 0 ? n : fail(`変数${dim.name}の要素数(${n})が正しくありません`);
	});
	const init = dim.init?.map((e): Leaf => e?.reduce(vm) ?? (dim.type === "number" ? 0n : ""));
	const dims = size.length > 0 ? size : [Math.max(1, init?.length ?? 1)];
	const cell = new Cell(dim.type, dim.name, dims, dim.flags.has("CHARADATA"));
	if (init != null) { cell.loadList(init); }
	cell.isConst = dim.flags.has("CONST");
	return cell;
}
