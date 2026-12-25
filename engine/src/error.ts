export type Line = {file: string; line: number; text: string};

/** 実行時エラー。発生行と呼び出し履歴を持つ */
export default class EraJSError extends Error {
	public constructor(message: string, public at: Line | undefined, public trace: string[]) {
		super(message);
	}

	public describe(): string {
		const pos = this.at ? `\n${this.at.file}:${this.at.line + 1}\n> ${this.at.text}` : "";
		const trace = this.trace.length > 0 ? `\n呼び出し元: ${this.trace.slice(-12).join(" > ")}` : "";
		return this.message + pos + trace;
	}
}

export function fail(message: string): never {
	throw new Error(message);
}
