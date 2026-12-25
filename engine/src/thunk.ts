import type Statement from "./statement";
import type {EraGenerator, Result} from "./statement";
import type VM from "./vm";

/** 文の並び。ラベルは内側のブロックのものも含めて位置を持つ */
export default class Thunk {
	public labelMap = new Map<string, number>();
	public sync: boolean;

	public constructor(public statement: Statement[], labels: Array<[string, number]>, nested: Array<[Thunk, number]>) {
		for (const [l, i] of labels) { if (!this.labelMap.has(l)) { this.labelMap.set(l, i); } }
		for (const [t, i] of nested) {
			for (const l of t.labelMap.keys()) { if (!this.labelMap.has(l)) { this.labelMap.set(l, i); } }
		}
		this.sync = statement.every((s) => s.exec !== undefined);
	}

	public *run(vm: VM, label?: string): EraGenerator {
		const st = this.statement;
		let i = label !== undefined ? this.labelMap.get(label) ?? 0 : 0;
		while (i < st.length) {
			const s = st[i];
			let result: Result | null;
			try {
				result = s.exec !== undefined ? s.exec(vm, label) : yield* s.run(vm, label);
			} catch (e) {
				throw vm.wrapError(e, s.raw);
			}
			label = undefined;
			if (result === null) { ++i; continue; }
			if (result.type === "goto") {
				const to = this.labelMap.get(result.label);
				if (to !== undefined) { i = to; label = result.label; continue; }
			}
			return result;
		}
		return null;
	}

	/** syncな時だけ呼べる */
	public exec(vm: VM, label?: string): Result | null {
		const st = this.statement;
		let i = label !== undefined ? this.labelMap.get(label) ?? 0 : 0;
		while (i < st.length) {
			const s = st[i];
			let result: Result | null;
			try {
				result = s.exec!(vm, label);
			} catch (e) {
				throw vm.wrapError(e, s.raw);
			}
			label = undefined;
			if (result === null) { ++i; continue; }
			if (result.type === "goto") {
				const to = this.labelMap.get(result.label);
				if (to !== undefined) { i = to; label = result.label; continue; }
			}
			return result;
		}
		return null;
	}
}
