import {compile, type EraJSError, type External, type Output, type Piece, type Request} from "../engine/src/index";

export class Run {
	public lines: Array<{text: string; pieces: Piece[]; align?: string}> = [];
	public outputs: Output[] = [];
	public saves = new Map<string, string>();
	public warnings: string[];
	public requests: Request[] = [];
	public done = false;
	public vm;
	public error?: EraJSError;
	private gen;
	public constructor(files: Record<string, string>, saves?: Map<string, string>, external: Partial<External> = {}) {
		if (saves) { this.saves = saves; }
		const {vm, warnings} = compile(new Map(Object.entries(files)));
		this.warnings = warnings;
		this.vm = vm;
		this.gen = vm.start({
			getFile: (n) => this.saves.get(n),
			listFiles: () => this.saves.keys(),
			setFile: (n, d) => { if (d === null) { this.saves.delete(n); } else { this.saves.set(n, d); } },
			getTime: () => new Date(2024, 0, 2, 3, 4, 5).getTime(),
			emit: (out) => {
				for (const o of out) {
					this.outputs.push(o);
					if (o.type === "content") { this.lines.push({text: o.children.map((c) => c.text).join(""), pieces: o.children, align: o.align}); }
					if (o.type === "line") { this.lines.push({text: `<${o.value}>`, pieces: []}); }
					if (o.type === "clear") { this.lines.length = Math.max(0, this.lines.length - o.count); }
				}
			},
			...external,
		});
		this.step(null);
	}
	private step(text: string | null) {
		try {
			const r = this.gen.next(text === null ? null : {text});
			if (r.done) { this.done = true; } else { this.requests.push(r.value); }
		} catch (e) { this.done = true; this.error = e as EraJSError; }
	}
	public toTitle(): this { this.lines = []; this.done = false; this.error = undefined; this.gen = this.vm.toTitle(); this.step(null); return this; }
	public send(...text: Array<string | null>): this { for (const t of text) { if (!this.done) { this.step(t); } } return this; }
	public get text(): string[] { return this.lines.map((l) => l.text); }
}

/** @SYSTEM_TITLE の中身だけを動かし、表示された行を返す */
export function title(body: string, rest = "", files: Record<string, string> = {}): Run {
	return new Run({"ERB/T.ERB": `@SYSTEM_TITLE\n${body}\nQUIT\n${rest}`, ...files});
}
