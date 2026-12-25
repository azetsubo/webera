export type Template = {
	no: number;
	file: string;
	name: string; callname: string; nickname: string; mastername: string;
	isAssi: number;
	/** 変数名 -> 添字 -> 値 */
	ints: Map<string, Map<number, number>>;
	cstr: Map<number, string>;
};

export type GameBase = {
	author: string; info: string; year: string; title: string; versionName: string; windowTitle: string; url: string;
	code: number; version: number; allowVersion: number; defaultChara: number; noItem: number;
};

export const NAME_FILES = [
	"ABL", "EXP", "TALENT", "PALAM", "TRAIN", "MARK", "ITEM", "BASE", "SOURCE", "EX", "STR", "EQUIP", "TEQUIP",
	"FLAG", "TFLAG", "CFLAG", "TCVAR", "CSTR", "STAIN", "CDFLAG1", "CDFLAG2", "STRNAME", "TSTR", "SAVESTR",
	"GLOBAL", "GLOBALS", "DAY", "TIME", "MONEY",
] as const;

export type Csv = {
	gamebase: GameBase;
	/** ファイル名(拡張子なし) -> 番号 -> 名前 */
	names: Map<string, Map<number, string>>;
	/** ファイル名(拡張子なし) -> 名前 -> 番号 */
	index: Map<string, Map<string, number>>;
	price: Map<number, number>;
	varSize: Map<string, number[]>;
	character: Map<number, Template>;
	warnings: string[];
};

/** 変数の添字に使える名前がどのCSVで定義されるか */
export const INDEX_SOURCE: Record<string, string> = {
	ABL: "ABL", EXP: "EXP", TALENT: "TALENT", UP: "PALAM", DOWN: "PALAM", PALAM: "PALAM", JUEL: "PALAM",
	GOTJUEL: "PALAM", CUP: "PALAM", CDOWN: "PALAM", TRAINNAME: "TRAIN", MARK: "MARK", ITEM: "ITEM",
	ITEMSALES: "ITEM", ITEMPRICE: "ITEM", LOSEBASE: "BASE", BASE: "BASE", MAXBASE: "BASE", DOWNBASE: "BASE",
	SOURCE: "SOURCE", EX: "EX", NOWEX: "EX", EQUIP: "EQUIP", TEQUIP: "TEQUIP", FLAG: "FLAG", TFLAG: "TFLAG",
	CFLAG: "CFLAG", TCVAR: "TCVAR", CSTR: "CSTR", STAIN: "STAIN", CDFLAGNAME1: "CDFLAG1", CDFLAGNAME2: "CDFLAG2",
	STR: "STRNAME", TSTR: "TSTR", SAVESTR: "SAVESTR", GLOBAL: "GLOBAL", GLOBALS: "GLOBALS",
	DAY: "DAY", TIME: "TIME", MONEY: "MONEY",
};

export function rows(text: string | undefined): string[][] {
	const out: string[][] = [];
	for (const line of (text ?? "").replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
		const body = line.replace(/;.*$/, "").trim();
		if (body !== "") { out.push(body.split(",").map((v) => v.trim())); }
	}
	return out;
}

const CHARA_KEY: Record<string, string> = {
	番号: "NO", 名前: "NAME", 呼び名: "CALLNAME", あだ名: "NICKNAME", 主人の呼び方: "MASTERNAME", 助手: "ISASSI",
	基礎: "BASE", 刻印: "MARK", 経験: "EXP", 能力: "ABL", 素質: "TALENT", 相性: "RELATION", フラグ: "CFLAG",
	装着物: "EQUIP", 珠: "JUEL",
};
const INT_KEYS = ["BASE", "MARK", "EXP", "ABL", "TALENT", "RELATION", "CFLAG", "EQUIP", "JUEL"];

export default function parseCSV(files: Map<string, string>): Csv {
	const names: Csv["names"] = new Map();
	const index: Csv["index"] = new Map();
	const warnings: string[] = [];
	const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
	const find = (name: string) => {
		for (const [path, text] of files) { if (base(path) === name) { return text; } }
		return undefined;
	};
	const readNames = (key: string, text: string | undefined) => {
		const byNo = names.get(key) ?? new Map<number, string>();
		const byName = index.get(key) ?? new Map<string, number>();
		for (const [no, name] of rows(text)) {
			const i = parseInt(no);
			if (isNaN(i) || name === undefined) { continue; }
			byNo.set(i, name);
			if (name !== "" && !byName.has(name)) { byName.set(name, i); }
		}
		names.set(key, byNo);
		index.set(key, byName);
	};
	for (const key of NAME_FILES) {
		readNames(key, find(key + ".CSV"));
		if (files.size > 0) { readAls(key); }
	}
	/** Emuera.EM: 名前の別名定義 (*.als) */
	function readAls(key: string) {
		const text = find(key + ".ALS");
		for (const [no, name] of rows(text)) {
			const i = parseInt(no);
			if (!isNaN(i) && name) { index.get(key)!.set(name, i); }
		}
	}
	for (const [path, text] of files) {
		if (path.endsWith(".ERD")) { readNames("ERD:" + base(path).slice(0, -4), text); }
	}

	const price = new Map<number, number>();
	for (const [no, , p] of rows(find("ITEM.CSV"))) {
		if (!isNaN(parseInt(no)) && p) { price.set(parseInt(no), parseInt(p) || 0); }
	}

	const varSize = new Map<string, number[]>();
	for (const [name, ...size] of rows(find("VARIABLESIZE.CSV"))) {
		const list = size.filter((v) => v !== "").map((v) => parseInt(v)).filter((v) => !isNaN(v));
		if (list.length > 0) { varSize.set(name.toUpperCase(), list); }
	}

	const gb: GameBase = {
		author: "", info: "", year: "", title: "", versionName: "", windowTitle: "", url: "",
		code: 0, version: 0, allowVersion: 0, defaultChara: -1, noItem: 0,
	};
	for (const [key, value = ""] of rows(find("GAMEBASE.CSV"))) {
		const n = parseInt(value) || 0;
		switch (key) {
			case "作者": gb.author = value; break;
			case "追加情報": gb.info = value; break;
			case "製作年": gb.year = value; break;
			case "タイトル": gb.title = value; break;
			case "バージョン名": gb.versionName = value; break;
			case "ウィンドウタイトル": gb.windowTitle = value; break;
			case "コード": gb.code = n; break;
			case "バージョン": gb.version = n; break;
			case "バージョン違い認める": gb.allowVersion = n; break;
			case "最初からいるキャラ": gb.defaultChara = n; break;
			case "アイテムなし": gb.noItem = n; break;
		}
	}

	const character = new Map<number, Template>();
	for (const [path, text] of files) {
		if (!base(path).startsWith("CHARA") || !path.endsWith(".CSV")) { continue; }
		const t: Template = {
			no: NaN, file: path, name: "", callname: "", nickname: "", mastername: "", isAssi: 0,
			ints: new Map(INT_KEYS.map((k) => [k, new Map()])), cstr: new Map(),
		};
		for (const row of rows(text)) {
			const key = CHARA_KEY[row[0]] ?? row[0].toUpperCase();
			switch (key) {
				case "NO": t.no = parseInt(row[1]); continue;
				case "NAME": t.name = row[1] ?? ""; continue;
				case "CALLNAME": t.callname = row[1] ?? ""; continue;
				case "NICKNAME": t.nickname = row[1] ?? ""; continue;
				case "MASTERNAME": t.mastername = row[1] ?? ""; continue;
				case "ISASSI": t.isAssi = parseInt(row[1]) || 0; continue;
			}
			if (key !== "CSTR" && !INT_KEYS.includes(key)) { continue; }
			const idx = /^-?\d+$/.test(row[1] ?? "") ?
				parseInt(row[1]) :
				index.get(INDEX_SOURCE[key] ?? "")?.get(row[1] ?? "");
			if (idx === undefined) {
				warnings.push(`${path}: "${row.join(",")}" の項目名が見つかりません`);
				continue;
			}
			if (key === "CSTR") { t.cstr.set(idx, row.slice(2).join(",")); continue; }
			t.ints.get(key)!.set(idx, row[2] === undefined || row[2] === "" ? 1 : parseInt(row[2]) || 0);
		}
		if (isNaN(t.no)) {
			// 番号行がない場合はファイル名から補う
			t.no = parseInt(/^CHARA(\d+)/.exec(base(path))?.[1] ?? "");
			if (isNaN(t.no)) { warnings.push(`${path}: 番号がありません`); continue; }
		}
		if (!character.has(t.no)) { character.set(t.no, t); }
	}

	return {gamebase: gb, names, index, price, varSize, character, warnings};
}
