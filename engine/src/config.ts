export type Config = ReturnType<typeof defaultConfig>;

export function defaultConfig() {
	return {
		foreColor: "C0C0C0", backColor: "000000", focusColor: "FFFF00",
		fontName: "ＭＳ ゴシック", fontSize: 18, lineHeight: 19, windowWidth: 760,
		printCPerLine: 3, printCLength: 25, saveDataNos: 20, maxLog: 5000,
		autoSave: true, useRename: false, useReplace: true, callnameFallback: false,
		ignoreTriple: false, searchSubdirectory: false, stringSetExpr: false,
		moneyLabel: "$", moneyFirst: true, maxShopItem: 100, drawLine: "-", bar1: "*", bar2: ".",
		title0: "最初からはじめる", title1: "ロードしてはじめる", comAble: 1, timeup: "時間切れ",
		stain: [0, 0, 2, 1, 8], expLv: [0, 1, 4, 20, 50, 200],
		palamLv: [0, 100, 500, 3000, 10000, 30000, 60000, 100000, 150000, 250000],
		pband: 4, relation: 0,
		/** GETCONFIG用に元の項目も保持する */
		raw: new Map<string, string>(),
		/** 設定ファイルに値が書かれていた項目 */
		given: new Set<string>(),
	};
}

type Key = Exclude<keyof Config, "raw" | "given">;
const ITEMS: Array<[Key, string, string]> = [
	["foreColor", "文字色", "Text color"], ["backColor", "背景色", "Background color"],
	["focusColor", "選択中文字色", "Highlight color"], ["fontName", "フォント名", "Font name"],
	["fontSize", "フォントサイズ", "Font size"], ["lineHeight", "一行の高さ", "Line height"],
	["windowWidth", "ウィンドウ幅", "Window width"], ["printCPerLine", "PRINTCを並べる数", "Items per line for PRINTC"],
	["printCLength", "PRINTCの文字数", "Number of Item characters for PRINTC"],
	["saveDataNos", "表示するセーブデータ数", "Save data count per page"], ["maxLog", "履歴ログの行数", "Max history log lines"],
	["autoSave", "オートセーブを行なう", "Make autosaves"], ["useRename", "_Rename.csvを利用する", "Use _Rename.csv file"],
	["useReplace", "_Replace.csvを利用する", "Use _Replace.csv file"],
	["callnameFallback", "CALLNAMEが空文字列の時にNAMEを代入する", "Use NAME if CALLNAME is empty"],
	["searchSubdirectory", "サブディレクトリを検索する", "Search subfolders"],
	["ignoreTriple", "FORM中の三連記号を展開しない", "Do not process triple symbols inside FORM"],
	["stringSetExpr", "文字列変数の代入に文字列式を強制する", "String variable assignment on valid with string expression"],
	["moneyLabel", "お金の単位", "Currency symbol"], ["moneyFirst", "単位の位置", "Currency symbol position"],
	["maxShopItem", "販売アイテム数", "Max shop item storage"], ["drawLine", "DRAWLINE文字", "DRAWLINE character"],
	["bar1", "BAR文字1", "BAR character 1"], ["bar2", "BAR文字2", "BAR character 2"],
	["title0", "システムメニュー0", "System menu 0"], ["title1", "システムメニュー1", "System menu 1"],
	["comAble", "COM_ABLE初期値", "Default COM_ABLE"], ["stain", "汚れの初期値", "Default Stain"],
	["timeup", "時間切れ表示", "Time up message"], ["expLv", "EXPLVの初期値", "Default EXPLV"],
	["palamLv", "PALAMLVの初期値", "Default PALAMLV"], ["pband", "PBANDの初期値", "Default PBAND"],
	["relation", "RELATIONの初期値", "Default RELATION"],
];

/** 版や翻訳による表記の違い */
const ALIAS: Record<string, Key> = {
	"Search files in subfolders": "searchSubdirectory", "Use _Rename.csv": "useRename", "Use _Replace.csv": "useReplace",
	"Letter Color": "foreColor", "Selected letters": "focusColor", "Distance between lines": "lineHeight",
};
/** 全角・半角、大文字・小文字、空白の違いは無視する */
const plain = (s: string) => s.normalize("NFKC").toUpperCase().replace(/\s+/g, "");
const KEYS = new Map<string, Key>([
	...Object.entries(ALIAS).map(([n, k]) => [plain(n), k] as const),
	...ITEMS.flatMap(([k, ja, en]) => [[plain(ja), k], [plain(en), k]] as const),
]);

/** emuera.config("項目:値")と _Replace.csv("項目,値")を読み込む */
export function readConfig(config: Config, text: string, sep: ":" | ","): void {
	for (const line of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
		if (line === "" || line[0] === ";") { continue; }
		const at = line.indexOf(sep);
		if (at < 0) { continue; }
		const name = line.slice(0, at).trim();
		const raw = line.slice(at + 1);
		const value = raw.trim();
		config.raw.set(name.toUpperCase(), value);
		const key = KEYS.get(plain(name));
		if (key === undefined || value === "") { continue; }
		config.given.add(key);
		const old = config[key];
		const target = config as unknown as Record<string, unknown>;
		if (key.endsWith("Color")) {
			const rgb = value.split(",").map(Number);
			if (rgb.length === 3 && rgb.every((v) => v >= 0 && v < 256)) {
				target[key] = rgb.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
			}
		} else if (typeof old === "boolean") {
			target[key] = /^(YES|TRUE|1|前)/i.test(value);
		} else if (typeof old === "number") {
			if (/^-?\d+$/.test(value)) { target[key] = Number(value); }
		} else if (Array.isArray(old)) {
			const list = value.split(/[/,]/).map(Number);
			if (list.every((v) => !isNaN(v))) { target[key] = list; }
		} else {
			target[key] = key === "bar1" || key === "bar2" ? value[0] : value;
		}
	}
}
