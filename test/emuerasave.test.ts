import assert from "node:assert/strict";
import {test} from "node:test";
import {gzipSync} from "node:zlib";
import {convertSave, exportFiles, pickSaves, textName, writeSave} from "../app/emuerasave";
import {compile, describeSave} from "../engine/src/index";
import {Run, title} from "./harness";
import {header, SaveWriter} from "./savefile";

const long = "あ".repeat(100);
const body = (w: SaveWriter) => {
	w.byte(0).i64(77).i64(100).str("見出し").i64(1);
	// キャラクタ: NO=1, NAME, BASE=[5, 0, 0, 300], ユーザー定義の文字列変数
	w.name(0x00, "NO").byte(1).name(0x10, "NAME").str(long);
	w.name(0x01, "BASE").i32(100).byte(5, 0xF0, 2, 0xD0).i16(300).byte(0xFF);
	w.byte(0xFD).name(0x11, "CNOTE").i32(3).byte(0xF0, 1, 0xD8).str("メモ").byte(0xFF, 0xFE);
	// 全体: MONEY, FLAG(64ビットと負の値), DA(1行空けて[2][1]=7、[3][0]=8), TA[1][2][3]=9
	w.name(0x01, "MONEY").i32(10).byte(0xD1).i32(123456).byte(0xFF);
	w.name(0x01, "FLAG").i32(10).byte(0xD2).i64(9007199254740993n).byte(0xD0).i16(-2).byte(0xFF);
	w.name(0x02, "DA").i32(100).i32(100).byte(0xF1, 2, 0xF0, 1, 7, 0xE0, 8, 0xFF);
	w.name(0x03, "TA").i32(100).i32(100).i32(100).byte(0xE1, 0xF1, 2, 0xF0, 3, 9, 0xFF);
	// ゲーム側と大きさ・型・名前が違うもの。GRID[1][4]は範囲外、[2][1]=6は残る
	w.name(0x02, "GRID").i32(3).i32(5).byte(0xE0, 0xF0, 4, 5, 0xE0, 0xF0, 1, 6, 0xFF);
	w.name(0x11, "KIND").i32(1).byte(0xD8).str("x").byte(0xFF).name(0x01, "GONE").i32(1).byte(3, 0xFF);
	return w.byte(0xFF);
};
const game = {
	"CSV/GAMEBASE.CSV": "コード,77\nバージョン,100\n",
	"ERB/H.ERH": "#DIM SAVEDATA GRID, 3, 3\n#DIM SAVEDATA KIND = 3\n#DIMS SAVEDATA CHARADATA CNOTE, 3\n",
};

test("Emueraのバイナリ形式のセーブデータを読む", async () => {
	const plain = body(header()).byte(0xFF).bytes();
	const packed = new Uint8Array([...header(0x0A50495A41524589n).bytes(), ...gzipSync(body(new SaveWriter()).byte(0xFF).bytes())]);
	for (const bytes of [plain, packed]) {
		const c = await convertSave("Save05 (1).sav", bytes);
		assert.equal(c.file, "save05.sav");
		assert.equal(c.text, "見出し");
		assert.equal(c.lost, false);
		const r = title("LOADDATA 5", "@EVENTLOAD\nQUIT\n", game);
		assert.match(r.error!.message, /セーブデータ5を読み込めません/);
		const saves = new Map([[c.file, c.data]]);
		const run = new Run({...game, "ERB/T.ERB": `@SYSTEM_TITLE
LOADDATA 5
@EVENTLOAD
PRINTFORML {MONEY} {FLAG:0} {FLAG:1} {DA:2:1} {DA:3:0} {TA:1:2:3}
PRINTFORML {CHARANUM} {NO:0} {STRLENSU(NAME:0)} {BASE:0:0} {BASE:0:3} %CNOTE:0:1%
PRINTFORML {GRID:2:1} {GRID:2:0} {KIND}
QUIT
`}, saves);
		assert.equal(run.error?.message, undefined);
		assert.deepEqual(run.text, ["123456 9007199254740993 -2 7 8 9", "1 1 100 5 300 メモ", "6 0 0"]);
	}
});

test("読めないセーブデータは理由を示す", async () => {
	const good = body(header()).bytes();
	await assert.rejects(convertSave("save00.sav", new TextEncoder().encode("77\n100\n見出しの文字\n0\n")), /テキスト形式/);
	await assert.rejects(convertSave("save00.sav", new Uint8Array(40)), /Emueraのセーブデータではありません/);
	await assert.rejects(convertSave("save00.sav", good.slice(0, good.length - 30)), /壊れている/);
	await assert.rejects(convertSave("データ.sav", good), /元の名前/);
	assert.equal((await convertSave("save00.sav", body(header()).byte(0x20).str("M").i32(0).byte(0xFF).bytes())).lost, true);
	const global = await convertSave("何でも.sav", header().byte(1).i64(77).i64(100).str("").byte(0xFF, 0xFF).bytes());
	assert.equal(global.file, "global.sav");
});

test("書き出した.savを読み直すと同じ内容になる", async () => {
	const good = body(header()).bytes();
	const c = await convertSave("save00.sav", good);
	const again = await convertSave("save00.sav", writeSave(JSON.parse(c.data)));
	assert.deepEqual(JSON.parse(again.data), JSON.parse(c.data));
	// 空き・行の終わり・面の終わりが混ざった配列
	for (let seed = 1; seed <= 300; ++seed) {
		let x = seed * 7919;
		const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor(x / 65536) % n; };
		const dims = Array.from({length: 1 + rnd(3)}, () => 1 + rnd(5));
		const text = rnd(2) === 1;
		const data = Array.from({length: dims.reduce((a, b) => a * b, 1)}, () => rnd(4) > 0 ? (text ? "" : 0) : text ? "字" : [1, 207, 208, -1, 40000, -3000000000, "9223372036854775807"][rnd(7)]);
		const save = {format: "webera" as const, kind: "global", code: 1, version: 1, text: "", vars: {V: {type: text ? "string" as const : "number" as const, dims, data}}};
		const back = JSON.parse((await convertSave("global.sav", writeSave(save))).data).vars.V;
		while (data.length > 0 && (data[data.length - 1] === 0 || data[data.length - 1] === "")) { data.pop(); }
		assert.deepEqual(back, {type: text ? "string" : "number", dims, data});
	}
});

test("weberaのセーブを.savにして読み直しても同じになる", async () => {
	const files = {...game, "CSV/CHARA1.CSV": "番号,1\n名前,ほたる\n", "ERB/T.ERB": `@SYSTEM_TITLE
ADDCHARA 1
MONEY = 777
TARGET = 0
DA:3:4 = -5
GRID:1:2 = 6
KIND = 0
BASE:0:2 = 8
CNOTE:0:2 = 書置き
SAVESTR:3 = 文字
SAVEDATA 3, "控え"
${SHOW}`};
	const first = new Run(files);
	assert.equal(first.error, undefined);
	const {vm} = compile(new Map(Object.entries(files)));
	vm.init();
	const c = await convertSave("save03.sav", writeSave(describeSave(vm, first.saves.get("save03.sav")!)));
	assert.equal(c.text, "控え");
	for (const data of [first.saves.get("save03.sav")!, c.data]) {
		const r = new Run({...files, "ERB/T.ERB": `@SYSTEM_TITLE\nLOADDATA 3\n@EVENTLOAD\n${SHOW}`}, new Map([["save03.sav", data]]));
		assert.equal(r.error, undefined);
		assert.deepEqual(r.text, ["777 0 -5 6 0 8 ほたる 書置き 文字"]);
	}
});
test("SAVETEXTの文章があっても書き出せて、読み直せる", () => {
	const files = {...game, "ERB/T.ERB": `@SYSTEM_TITLE
MONEY = 5
SAVEDATA 0, "控え"
A = SAVETEXT("・ 春の月 22日//続き", 1700)
A = SAVETEXT("名前付き", "memo/日記.txt")
QUIT
`};
	const first = new Run(files);
	assert.equal(first.error, undefined);
	const {vm} = compile(new Map(Object.entries(files)));
	vm.init();
	const out = exportFiles(first.saves, (raw) => describeSave(vm, raw));
	assert.deepEqual(Object.keys(out).sort(), ["memo/日記.txt", "sav/save00.sav", "sav/txt1700.txt"]);
	assert.deepEqual([...out["sav/txt1700.txt"].slice(0, 3)], [0xEF, 0xBB, 0xBF]);
	assert.equal(new TextDecoder().decode(out["sav/txt1700.txt"]), "・ 春の月 22日//続き");
	assert.deepEqual([...pickSaves(Object.entries(out)).keys()].sort(), ["sav/save00.sav", "sav/txt1700.txt", "text/memo/日記.txt"]);
	assert.equal(textName("sav/txt1700.txt"), "txt1700.txt");
	// ゲームごと固めたZIPでは、説明書などを取り込まない
	assert.deepEqual([...pickSaves([["sav/save00.sav", 0], ["readme.txt", 0], ["ERB/a.erb", 0]]).keys()], ["sav/save00.sav"]);
});
const SHOW = "PRINTFORML {MONEY} {TARGET} {DA:3:4} {GRID:1:2} {KIND} {BASE:0:2} %NAME:0% %CNOTE:0:2% %SAVESTR:3%\nQUIT\n";
