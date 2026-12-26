import type {Line} from "./error";
import {Call, Variable} from "./expr";
import type Statement from "./statement";
import {methods, STUBBED, UNSUPPORTED} from "./statement/methods";
import type Thunk from "./thunk";
import type VM from "./vm";

export type Problem = {line: Line; message: string; level: "error" | "limited"};
const KEYWORDS = new Set(["FORWARD", "BACK", "LEFT", "RIGHT", "CENTER"]);

/** ゲームを実行せずに全関数を解析し、動かない見込みの行を集める */
export default function check(vm: VM): Problem[] {
	vm.init();
	const out: Problem[] = [];
	for (const fn of vm.code.fnList) {
		const add = (line: Line, message: string, level: Problem["level"] = "error") => { out.push({line, message, level}); };
		const local = new Set<string>();

		const walk = (o: unknown, line: Line): void => {
			if (o === null || typeof o !== "object") { return; }
			if (Array.isArray(o)) { for (const x of o) { walk(x, line); } return; }
			if (o instanceof Variable) {
				if (!vm.hasVariable(o.name) && !local.has(o.name) && !KEYWORDS.has(o.name) && o.scope === undefined) {
					add(line, `変数${o.raw}が見つかりません`);
				}
				o.index.forEach((x, i) => {
					// 添字の名前は、変数でなければCSVの項目名
					if (x instanceof Variable && x.index.length === 0 && !vm.hasVariable(x.name) && !local.has(x.name)) {
						if (vm.findIndex(o.name, x.raw, i) === undefined) { add(line, `${o.name}の項目名"${x.raw}"が見つかりません`); }
					} else { walk(x, line); }
				});
				return;
			}
			if (o instanceof Call) {
				if (!vm.fnMap.has(o.name)) {
					if (!(o.name in methods) || UNSUPPORTED.includes(o.name)) { add(line, `関数${o.name}は未対応、または未定義です${vm.why(o.name)}`); }
					else if (STUBBED.includes(o.name)) { add(line, `関数${o.name}はブラウザ版では働きません`, "limited"); }
				}
				walk(o.arg, line);
				return;
			}
			for (const x of Object.values(o)) { walk(x, line); }
		};
		const visit = (t: Thunk): void => {
			for (const s of t.statement) {
				const name = /^[A-Z_0-9]+/i.exec(s.raw.text)?.[0].toUpperCase() ?? "";
				try {
					const vari = /^VAR[IS][\s　]+([^\s　,=]+)/i.exec(s.raw.text);
					if (vari) { local.add(vari[1].toUpperCase()); }
					if (UNSUPPORTED.includes(name)) { add(s.raw, `命令${name}は未対応です`); }
					else if (STUBBED.includes(name)) { add(s.raw, `命令${name}はブラウザ版では働きません`, "limited"); }
					const text = s.raw.text;
					const assignsLocal = [...local].some((l) => text.toUpperCase().startsWith(l));
					if (!assignsLocal) { walk(s.parts?.(vm), s.raw); }
				} catch (e) { add(s.raw, (e as Error).message); }
				for (const b of (s as Statement & {blocks?: Thunk[]}).blocks ?? []) { visit(b); }
			}
		};
		try {
			fn.prepare(vm);
			const ctx = vm.pushContext(fn);
			for (const [name, cell] of fn.placeholders(vm)) { ctx.dynamic.set(name, cell); }
			visit(fn.thunk);
		} catch (e) {
			add(fn.head, (e as Error).message);
		} finally { vm.unwind(); }
	}
	return out;
}
