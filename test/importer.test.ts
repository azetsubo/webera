import assert from "node:assert/strict";
import {test} from "node:test";
import {locate} from "../app/importer";
import {decodeText} from "../app/text";
import {defaultConfig, readConfig} from "../engine/src/config";

const names = (...paths: string[]) => [...locate(new Map(paths.map((p) => [p, new Uint8Array([paths.indexOf(p)])])))].map(([k]) => k);

test("ZIPの中からゲームの最上位を見つける", () => {
	assert.deepEqual(names("g/emuera.config", "g/csv/a.csv", "g/erb/sub/a.erb"), ["EMUERA.CONFIG", "CSV/A.CSV", "ERB/SUB/A.ERB"]);
	// 途中にerbという階層がある
	assert.deepEqual(names("x/erb/g/emuera.config", "x/erb/g/CSV/a.csv", "x/erb/g/ERB/a.erb"), ["EMUERA.CONFIG", "CSV/A.CSV", "ERB/A.ERB"]);
	// ERBの中にERBがある
	assert.deepEqual(names("CSV/a.csv", "ERB/a.erb", "ERB/x/ERB/b.erb", "ERB/x/ERB/c.erb"), ["CSV/A.CSV", "ERB/A.ERB", "ERB/X/ERB/B.ERB", "ERB/X/ERB/C.ERB"]);
	// 設定ファイルだけ別の階層にある
	assert.ok(names("emuera.config", "g/CSV/a.csv", "g/ERB/a.erb").includes("EMUERA.CONFIG"));
	assert.deepEqual(names("a.erb/readme.txt", "ERB\\a.erb"), ["A.ERB/README.TXT", "ERB/A.ERB"]);
	assert.throws(() => names("a.erb"), /ERBフォルダが見つかりません/);
});

test("設定名の表記や文字コードの違いを吸収する", () => {
	for (const line of ["サブディレクトリを検索する:YES", "ｻﾌﾞﾃﾞｨﾚｸﾄﾘを検索する : yes", "Search subfolders:YES", "SEARCH FILES IN SUBFOLDERS:True", "サブディレクトリを検索する:1"]) {
		const c = defaultConfig();
		readConfig(c, line, ":");
		assert.equal(c.searchSubdirectory, true, line);
	}
	const be = new Uint8Array([0xFE, 0xFF, 0x30, 0x42]);
	assert.equal(decodeText(be), "あ");
});
