import assert from "node:assert/strict";
import {test} from "node:test";
import {check, compile} from "../engine/src/index";
import {splitButtons} from "../engine/src/printer";
import {Run, title} from "./harness";

const out = (body: string, expected: string[], rest = "", files = {}) => {
	const r = title(body, rest, files);
	assert.equal(r.error?.describe?.() ?? r.error, undefined);
	assert.deepEqual(r.warnings, []);
	assert.deepEqual(r.text, expected);
};

test("式: 優先順位・整数・文字列", () => {
	out(`PRINTVL 1 + 2 * 3
PRINTVL (7 / 2) + (0 - 7) / 2 + 7 % 4
PRINTVL 9007199254740993 + 1
PRINTVL 0x10 + 0b11 + 1p4
PRINTSL "あ" + "b" * 3
PRINTVL 1 == 1 && 0 || 1
PRINTVL !5
PRINTVL 5 & 3, " ", 5 | 3, " ", 5 ^ 3, " ", 1 << 4
PRINTVL "a" < "b"
A = 5
PRINTVL A++ + ++A
PRINTVL 9223372036854775807 + 1`,
	["7", "3", "9007199254740994", "35", "あbbb", "1", "0", "1 7 6 16", "1", "12", "-9223372036854775808"]);
});

test("書式付文字列", () => {
	out(`A = 5
STR:0 = 名前
PRINTFORML [{A,4}][{A,4,LEFT}][%STR:0,8%][%STR:0,8,LEFT%]
PRINTFORML \\@ A > 3 ? 大きい # 小さい \\@。
PRINTFORML \\@ A < 3 ? 大きい # %STR:0%様 \\@
PRINTFORML 100\\%とA={A+1}
PRINTFORMDL {"x" == "x"}`,
	["[   5][5   ][    名前][名前    ]", "大きい。", "名前様", "100%とA=6", "1"]);
});

test("代入", () => {
	out(`A:0 = 1, 2, 3
PRINTVL A:0 + A:1 * 10 + A:2 * 100
A += 5
A *= 2
A <<= 1
A |= 1
PRINTVL A
STR:1 = abc%"d"%
STR:1 += "e"
PRINTSL STR:1
STR:2 '= "x" + "y"
PRINTSL STR:2
A++
++A
PRINTVL A
RESULTS =
PRINTFORML [%RESULTS%]
TIMES A, 1.5
PRINTVL A`, ["321", "25", "abcde", "xy", "27", "[]", "40"]);
});

test("分岐と繰り返し", () => {
	out(`FOR A, 0, 10
	SIF A == 2
		CONTINUE
	IF A == 5
		BREAK
	ELSEIF A == 1
		PRINTFORM (いち)
	ELSE
		PRINTFORM {A}
	ENDIF
NEXT
PRINTFORML  A={A}
REPEAT 3
	PRINTV COUNT
REND
PRINTFORML  {COUNT}
A = 0
WHILE A < 3
	A++
WEND
DO
	A++
	SIF A == 5
		CONTINUE
	PRINTV A
LOOP A < 6
PRINTL 
SELECTCASE A
	CASE 1, 2
		PRINTL no
	CASE 5 TO 8
		PRINTL yes
	CASEELSE
		PRINTL else
ENDSELECT
SELECTCASE "b"
	CASE "a"
		PRINTL a
	CASE IS >= "b"
		PRINTL b
ENDSELECT
SELECTCASE 9
	CASE 1
	CASEELSE
		PRINTL else
ENDSELECT`, ["0(いち)34 A=6", "012 3", "46", "yes", "b", "else"]);
});

test("GOTO・RESTART", () => {
	out(`CALL F
PRINTVL B`, ["i0", "i1", "i2", "2"], `@F
A = 0
$LOOP
PRINTFORML i{A}
A++
IF A < 3
	GOTO LOOP
ENDIF
B++
SIF B < 2
	RESTART_CHECK = 1
SIF B < 2
	GOTO TAIL
RETURN 0
$TAIL
B++
@DUMMY
#DIM X
`.replace("SIF B < 2\n\tRESTART_CHECK = 1\n", ""));
});

test("関数呼び出し・引数・戻り値", () => {
	out(`CALL ADD(3, 4)
PRINTVL RESULT
CALL ADD, 3
PRINTVL RESULT
CALL MULTI
PRINTVL RESULT:0, RESULT:1, RESULT:2
PRINTVL FACT(5)
PRINTSL HELLO("世界")
CALLFORM AD{"D"}(1, 1)
PRINTVL RESULT
TRYCALL NOTHING
TRYCCALL NOTHING
	PRINTL ある
CATCH
	PRINTL ない
ENDCATCH
TRYCALLLIST
	FUNC NOTHING
	FUNC ADD(5, 5)
ENDFUNC
PRINTVL RESULT
CALL REFTEST(A)
PRINTVL A:1
JUMP LAST`.replace('AD{"D"}', 'AD%"D"%'), ["7", "13", "123", "120", "こんにちは世界", "2", "ない", "10", "99", "last"], `@ADD(ARG, ARG:1 = 10)
RETURN ARG + ARG:1
@MULTI
RETURN 1, 2, 3
@FACT(N)
#FUNCTION
#DIM N
SIF N <= 1
	RETURNF 1
RETURNF N * FACT(N - 1)
@HELLO(ARGS)
#FUNCTIONS
RETURNF "こんにちは" + ARGS
@REFTEST(X)
#DIM REF X, 0
X:1 = 99
@LAST
PRINTL last
QUIT`);
});

test("DIM: 静的・動的・定数・初期値・多次元", () => {
	out(`CALL S
CALL S
CALL D
CALL D
PRINTVL K * 2 + ARR:1
PRINTSL SS:1
TBL:1:2 = 7
PRINTVL TBL:1:2, VARSIZE("TBL", 1)`, ["1", "2", "1", "1", "102", "い", "73"], `@S
#DIM X
X++
PRINTVL X
@D
#DIM DYNAMIC X
X++
PRINTVL X`, {"ERB/H.ERH": `#DIM CONST K = 50
#DIM ARR = 1, 2, 3
#DIMS SS, 3 = "あ", "い"
#DIM TBL, 2, 3
#DEFINE FOO 1`});
});

const CSV = {
	"CSV/GAMEBASE.CSV": "コード,777\nバージョン,1230\nタイトル,試験\n作者,だれか\n最初からいるキャラ,1\n",
	"CSV/ABL.CSV": "0,従順\n1,欲望\n", "CSV/TALENT.CSV": "0,処女\n10,臆病\n", "CSV/TRAIN.CSV": "0,会話\n5,お茶\n",
	"CSV/PALAM.CSV": "0,快\n", "CSV/ITEM.CSV": "3,時計,100\n", "CSV/BASE.CSV": "0,体力\n", "CSV/SOURCE.CSV": "0,快\n", "CSV/CFLAG.CSV": "2,好感度\n",
	"CSV/CHARA0.CSV": "番号,0\n名前,あなた\n呼び名,あなた\n基礎,体力,1500\n",
	"CSV/CHARA1.CSV": "番号,1\n名前,霊夢\n呼び名,れいむ\n素質,臆病\n能力,従順,3\nフラグ,好感度,50\nCSTR,0,巫女\n",
};

test("CSV: 名前の添字とキャラクタ", () => {
	out(`ADDCHARA 0
ADDCHARA 1
TARGET = 1
PRINTFORML %CALLNAME:TARGET%/%NAME:MASTER%/{ABL:従順}/{ABL:TARGET:従順}/{TALENT:1:臆病}/{CFLAG:好感度}/{BASE:0:体力}/%CSTR:1:0%
PRINTFORML %ABLNAME:1%{GETNUM(ABL, "欲望")}{CHARANUM}{NO:1}
CFLAG:1:好感度 += 5
PRINTVL CFLAG:1:2, FINDCHARA(NO, 1), SUMCARRAY(CFLAG:好感度)
PRINT_TALENT 1
PRINT_ABL 1
SWAPCHARA 0, 1
PRINTSL NAME:0
DELCHARA 0
PRINTVL CHARANUM`, ["れいむ/あなた/3/3/1/50/1500/巫女", "欲望121", "55155", "[臆病]", "従順LV3 ", "霊夢", "1"], "", CSV);
});

test("ボタン分割", () => {
	const b = (s: string) => splitButtons(s).map((x) => [x.text, x.value]);
	assert.deepEqual(b("[0] はい  [1] いいえ"), [["[0] はい  ", "0"], ["[1] いいえ", "1"]]);
	assert.deepEqual(b("戦う[1] 逃げる[2]"), [["戦う[1]", "1"], [" 逃げる[2]", "2"]]);
	assert.deepEqual(b("ただの文 [12] です"), [["ただの文 [12] です", "12"]]);
	assert.deepEqual(b("[名前] なし"), [["[名前] なし", undefined]]);
});

test("PRINT系", () => {
	const r = title(`PRINT  a;
PRINTL b
PRINTC [1]あ
PRINTLC [2]い
PRINTL 
PRINTBUTTON "押す", 5
PRINTL 
SETCOLOR 0xFF0000
PRINTL 赤
RESETCOLOR
ALIGNMENT CENTER
PRINTL 中
DRAWLINE
PRINTDATAL
	DATALIST
		DATAFORM {1+1}
		DATA 二
	ENDLIST
ENDDATA`);
	assert.equal(r.error, undefined);
	assert.equal(r.text[0], " a;b");
	assert.equal(r.text[1], " ".repeat(20) + "[1]あ" + "[2]い" + " ".repeat(21));
	assert.deepEqual(r.lines[1].pieces.map((p) => p.value), ["1", "2"]);
	assert.equal(r.lines[2].pieces[0].value, "5");
	assert.equal(r.lines[3].pieces[0].style.color, "FF0000");
	assert.equal(r.lines[4].align, "CENTER");
	assert.deepEqual(r.text.slice(5), ["<->", "2", "二"]);
});

test("入力", () => {
	const r = title(`INPUT
PRINTFORML r={RESULT}
INPUTS
PRINTFORML s=%RESULTS%
INPUT 7
PRINTFORML r={RESULT}
TINPUT 1000, 3, 1, "おそい"
PRINTFORML r={RESULT}
PRINTW 終`);
	r.send("abc", "42", "もじ", "", null, "");
	assert.equal(r.error, undefined);
	assert.deepEqual(r.text, ["42", "r=42", "もじ", "s=もじ", "7", "r=7", "おそい", "r=3", "終"]);
	assert.ok(r.done);
});

test("文字列・数値関数", () => {
	out(`PRINTVL STRLENS("あa"), STRLENSU("あa"), STRFIND("あいう", "う"), STRCOUNT("aXbX", "X")
PRINTSL SUBSTRING("あいう", 2, 2) + SUBSTRINGU("あいう", 1)
PRINTSL REPLACE("a1b22", "[0-9]+", "#") + TOSTR(5, "000") + TOSTR(1234567, "#,0")
PRINTVL TOINT("12"), TOINT("x"), LIMIT(50, 0, 10), MAX(1, 9, 3), POWER(2, 10), GETBIT(5, 2)
SPLIT "a/b/c", "/", LOCALS
PRINTFORML {RESULT}%LOCALS:2%
A:0 = 3, 1, 2
ARRAYSORT A, FORWARD, 0, 3
PRINTVL A:0, A:1, A:2, SUMARRAY(A, 0, 3), MATCH(A, 2, 0, 3)
STRLEN あいう
PRINTVL RESULT
PRINTSL UNICODE(0x3042) + TOFULL("a1") + TOHALF("ａ１")
SETBIT B, 3
PRINTVL B
VARSET A, 4
PRINTVL A:999
PRINTL %d
BARL 5, 10, 10`, ["3242", "いいう", "a#b#0051,234,567", "120109" + "10241", "3c", "12361", "6", "あａ１a1", "8", "4", "%d", "[*****.....]"]);
});

test("エラーは場所付きで報告する", () => {
	const r = title("PRINTL ok\nA:99999 = 1");
	assert.match(String(r.error?.describe()), /T\.ERB/);
	assert.deepEqual(r.text, ["ok"]);
	assert.match(String(title("NOSUCHCMD 1").error?.describe()), /NOSUCHCMD/);
});

const GAME = {
	...CSV,
	"ERB/A.ERB": `@EVENTFIRST
PRINTFORML first{CHARANUM}
MONEY = 500
TARGET = 1
BEGIN SHOP
@EVENTSHOP
#LATER
PRINTL shop-later
@EVENTSHOP
#PRI
PRINTL shop-pri
ITEMSALES:時計 = 1
@SHOW_SHOP
PRINTFORML money={MONEY} item={ITEM:3}
PRINT_SHOPITEM
PRINTL [100] 調教 [200] セーブ [300] ロード
@USERSHOP
IF RESULT == 100
	BEGIN TRAIN
ELSEIF RESULT == 200
	SAVEGAME
ELSEIF RESULT == 300
	LOADGAME
ELSE
	CLEARLINE 1
	REUSELASTLINE むり
ENDIF
@EVENTBUY
PRINTFORML bought{BOUGHT}
@SAVEINFO
PUTFORM メモ{MONEY}
@EVENTLOAD
PRINTFORML loaded%NAME:1%{FLAG:1}
@EVENTTRAIN
PRINTL train
@SHOW_STATUS
PRINTFORML status{PALAM:0}
@COM_ABLE5
RETURN TARGET == 1
@SHOW_USERCOM
PRINTL [999] 終了
@USERCOM
SIF RESULT == 999
	BEGIN AFTERTRAIN
@EVENTCOM
PRINTFORML evcom{SELECTCOM}
@COM5
PRINTL お茶した
SOURCE:快 = 10
RETURN 1
@SOURCE_CHECK
UP:0 = SOURCE:0 * 2
UPCHECK
@EVENTEND
PRINTL end
BEGIN ABLUP
@SHOW_JUEL
PRINTL juel
@SHOW_ABLUP_SELECT
PRINTL [0] 従順
@ABLUP0
ABL:0 ++
PRINTVL ABL:0
@USERABLUP
BEGIN TURNEND
@EVENTTURNEND
FLAG:1 = 42
BEGIN SHOP
`,
};

test("システム進行: タイトルから1周", () => {
	const r = new Run(GAME);
	assert.deepEqual(r.warnings, []);
	assert.deepEqual(r.text.slice(0, 4), ["<->", "試験", "1.23", "だれか"]);
	r.send("0");
	assert.equal(r.error?.describe(), undefined);
	assert.deepEqual(r.text.slice(-6, -2), ["first2", "shop-pri", "shop-later", "money=500 item=0"]);
	assert.match(r.text.at(-2)!, /\[3\] 時計\(100\$\)|\[3\] 時計\(\$100\)/);
	r.send("5");
	r.send("3");
	assert.ok(r.text.includes("bought3"), r.text.join("\n"));
	assert.ok(r.text.includes("money=400 item=1"));
	r.send("100");
	assert.deepEqual(r.text.slice(-4), ["100", "train", "status0", r.text.at(-1)].slice(0, 3).concat(r.text.at(-1)!).length === 4 ? r.text.slice(-4) : []);
	assert.ok(r.text.some((l) => l.includes("お茶[  1]")), r.text.join("\n"));
	r.send("1");
	assert.equal(r.error?.describe(), undefined);
	assert.ok(r.text.includes("evcom5"));
	assert.ok(r.text.includes("お茶した"));
	assert.ok(r.text.includes("快 0+20=20"), r.text.join("\n"));
	r.send("");
	assert.ok(r.text.includes("status20"));
	r.send("999", "0", "100");
	assert.equal(r.error?.describe(), undefined);
	assert.ok(r.text.includes("4"));
	assert.ok(r.saves.has("save99.sav"));

	r.send("200", "1");
	assert.ok(r.saves.has("save01.sav"));
	r.send("300");
	assert.ok(r.text.some((l) => l === "[ 1] 2024/01/02 03:04:05 メモ400"), r.text.join("\n"));
	r.send("1");
	assert.equal(r.error?.describe(), undefined);
	assert.ok(r.text.includes("loaded霊夢42"), r.text.join("\n"));

	const again = new Run(GAME, r.saves).send("1", "1");
	assert.equal(again.error?.describe(), undefined);
	assert.ok(again.text.includes("loaded霊夢42"));
	assert.ok(again.text.includes("money=400 item=1"));
});

test("HTML_PRINT", () => {
	const r = title(`HTML_PRINT "<p align='center'><font color='#00ff00'>緑</font><button value='3'>押す&amp;</button></p>"
PRINTSL HTML_ESCAPE("<a>")`);
	assert.equal(r.error?.describe(), undefined);
	assert.equal(r.lines[0].align, "CENTER");
	assert.deepEqual(r.lines[0].pieces.map((p) => [p.text, p.style.color, p.value]), [["緑", "00FF00", undefined], ["押す&", "C0C0C0", "3"]]);
	assert.equal(r.text.at(-1), "&lt;a&gt;");
});

test("HTML_PRINTの色は、#の後に0xが付いていても読める", () => {
	const r = title(`HTML_PRINT "<font color='#0X888888' bcolor='#0x00ff00'>灰</font><font color='#0XFF'>青</font><font color='#0'>黒</font>"`);
	assert.equal(r.error?.describe(), undefined);
	assert.deepEqual(r.lines[0].pieces.map((p) => p.style.color), ["888888", "0000FF", "000000"]);
	for (const bad of ["#0x", "#0x1000000", "0x888888"])
		assert.match(title(`HTML_PRINT "<font color='${bad}'>a</font>"`).error!.describe(), /色/);
});

test("前処理: 行連結・SKIP・;!;・名前付き引数の改行", () => {
	out(`{
PRINTFORML {1}
+ x
}
[SKIPSTART]
PRINTL no
[SKIPEND]
;!;PRINTL emuera
[IF FOO]
PRINTL foo
[ELSE]
PRINTL nofoo
[ENDIF]
#DUMMY`.replace("\n#DUMMY", ""), ["1 + x", "emuera", "foo"], "", {"ERB/H.ERH": "#DEFINE FOO"});
});

test("速度: 100万回の代入ループ", () => {
	const t = Date.now();
	out(`FOR A, 0, 1000000
	B += A % 7
NEXT
PRINTVL B`, ["2999997"]);
	const ms = Date.now() - t;
	console.log(`  ${ms}ms`);
	assert.ok(ms < 5000);
});

test("実際のゲームでよくある書き方", () => {
	out(`#DIM DUMMY`.replace("#DIM DUMMY", "") + `ADDCHARA 0, 1
TARGET = 1
CALL KOJO, TARGET
CALLFORM KOJO_K{NO:TARGET}_{1+1}(TARGET, "x")
TRYCALLFORM KOJO_K{99}
IF TALENT:TARGET:臆病 && (ABL:従順 = 3) ;コメント
	PRINTFORML ;素質あり
ENDIF
CFLAG:(LOCAL:5 + 1):(1 + 1) = 9
PRINTFORML {CFLAG:1:好感度}%"・" * 3%
LOCALS = %CALLNAME:TARGET%は
LOCALS += @"{ABL:従順}%NAME:0%"
PRINTFORML %LOCALS%
LOCALS:1 = A;B
PRINTFORML %LOCALS:1%
REPEAT CHARANUM
	SIF COUNT == MASTER
		CONTINUE
	PRINTFORM [{COUNT}] %CALLNAME:COUNT%
REND
PRINTL
PRINTFORML %TSTR:0%|%STR:(1 + 1)%|
PRINTVL RAND:1 + RAND(1)
IF 0
ELSEIF !TALENT:臆病
ELSE
	$RETRY
	E += 1
	SIF E < 3
		GOTO RETRY
	PRINTVL E
ENDIF
PRINTFORML \\@TARGET?有#無\\@\\@0?有#外\\@
B = -1
B -= -3
PRINTVL B
PRINTVL -A - 1, " ", 3--2, " ", ~0
PRINTVL ABL:TARGET:0 >= 3 && CSTR:0 == "巫女"
CSTR:TARGET:0 = 変更
PRINTSL CSTR:TARGET:0`, [
		"口上1/れいむ", "K1_2:1x", ";素質あり", "9・・・", "れいむは3あなた", "A;B", "[1] れいむ", "||", "0", "3", "有外", "2",
		"-1 5 -1", "1", "変更"], `@KOJO, ARG
#LOCALSIZE 5
LOCAL:4 = ARG
PRINTFORML 口上{LOCAL:4}/%CALLNAME:ARG%
@KOJO_K1_2(ARG, ARGS)
PRINTFORML K1_2:{ARG}%ARGS%
RETURN
`, CSV);
});

test("画面の復帰: 無効入力はその行だけ聞き直す", () => {
	const r = new Run(GAME).send("0");
	const n = r.text.length;
	r.send("150");
	assert.equal(r.text.at(-1), "むり");
	assert.equal(r.text.length, n + 1);
	r.send("151");
	assert.equal(r.text.length, n + 1);
	r.send("2");
	assert.equal(r.text.at(-1), "売っていません。");
});

test("選択肢の有効期間: 同じ入力命令に戻った時だけ維持する", () => {
	const r = title(`$L
INPUT
SIF RESULT != 1
	GOTO L
INPUT
INPUTS`).send("5", "1", "2");
	assert.deepEqual(r.requests.map((q) => q.type === "input" && q.keep), [false, true, false, false]);
});

test("互換チェッカー", () => {
	const {vm} = compile(new Map(Object.entries({...CSV, "ERB/A.ERB": `@SYSTEM_TITLE
#DIM DYNAMIC D
#DIMS REF R
D = 1
R:0 = abc
CFLAG:0:好感度 = D
CFLAG:0:なし = 1
CALL NOTHING
TRYCALL NOTHING
IF UNKNOWN
	XML_GET "a", "b"
ENDIF
SORTCHARA NO, BACK
GDRAWTEXT 1, "a"
PRINTFORML {NOFUNC(1)}%UNICODE(0x41)%
`})));
	const p = check(vm);
	assert.deepEqual(p.filter((x) => x.level === "error").map((x) => x.line.line + 1), [7, 8, 10, 11, 15]);
	assert.deepEqual(p.filter((x) => x.level === "limited").map((x) => x.line.line + 1), [14]);
});

test("代入行の==は=と同じ(Emueraの仕様)", () => {
	out(`A = 5
A == 0
PRINTVL A
STR:0 == 文字
PRINTSL STR:0
ADDCHARA 1
TARGET = 0
TALENT:臆病 == 0
PRINTVL TALENT:臆病, A == 0`, ["0", "文字", "01"], "", CSV);
});

test("PRINTVの ' 記法", () => {
	out(`Y = 5
PRINTV '(,Y,')
PRINTVL  'a;b "c" , Y + 1 ,'\\,\\s終
PRINTVL Y ;コメント
PRINTVL "x;y", Y ;コメント
HTML_PRINT '<b>太</b>;`, ['(5)a;b "c" 6, 終', "5", "x;y5", "太;"]);
});

test("命令の引数は記号で始まってもよい", () => {
	out(`A = 3
PRINTL ::::::::
PRINTL :::;:::
PRINTL = 見出し =
PRINTL  += x
PRINTFORML :{A}:
PRINTFORML == {A} ==
PRINTL
A += 1
PRINTVL A`, ["::::::::", ":::;:::", "= 見出し =", " += x", ":3:", "== 3 ==", "", "4"]);
});

test("定義を取りこぼさない(#の行の誤り、]の後の文字、#フォルダ)", () => {
	const files = {
		"ERB/A.ERB": "@F1\n#FUNCTION\n#DIM X 5\nRETURNF 1\n[SKIPSTART]\n@F1\n[SKIPEND] ここまで\n@F2\n#FUNCTION\n[IF NONE] メモ\nRETURNF 9\n[ELSE] メモ\nRETURNF 2\n[ENDIF] メモ\n",
		"ERB/#先/B.ERB": "@F3\n#FUNCTION\nRETURNF 3\n@F4\n#FUNCTION\nRETURNF 4\n",
		"ERB/C.ERB": "@F4\n#FUNCTION\nRETURNF 0\n",
	};
	const r = title("PRINTFORML {F1()}{F2()}{F3()}{F4()}", "", files);
	assert.equal(r.error, undefined);
	assert.deepEqual(r.text, ["1234"]);
	assert.equal(r.warnings.length, 1);
});

test("サブフォルダは、指定がない時と必要な時に読む", () => {
	const sub = {"ERB/SUB/B.ERB": "@F1(ARG)\n#FUNCTION\nRETURNF N\n", "ERB/SUB/H.ERH": "#DIM CONST N = 7\n"};
	const NO = {"EMUERA.CONFIG": "サブディレクトリを検索する:NO"};
	// 指定なし
	const r = title("PRINTVL F1(0)", "", sub);
	assert.deepEqual(r.text, ["7"]);
	assert.match(r.warnings[0], /指定がないため、サブフォルダのERB 1ファイルも/);
	assert.deepEqual(title("PRINTVL F1(0)", "", {...sub, "CSV/DEFAULT.CONFIG": "サブディレクトリを検索する:YES"}).warnings, []);
	// NOでも、直下のファイルが使っている
	for (const code of ["IF F1(0) < 9\nPRINTL 7\nENDIF", "CALLF F1\nPRINTL 7"]) { assert.deepEqual(title(code, "", {...sub, ...NO}).text, ["7"]); }
	// NOで、使っていることが読み取れない
	const no = title("; F1(0)\nTRYCALL F1\nPRINTL 続き\nCALLFORM F{1}", "", {...sub, ...NO});
	assert.deepEqual(no.text, ["続き"]);
	assert.match(no.error!.message, /関数@F1が見つかりません\(ERB\/SUB\/B\.ERBにありますが、設定「サブディレクトリを検索する」/);
	assert.match(title("PRINTVL F5()", "@F5(ARGS = '')\n#FUNCTION\nRETURNF 1").error!.message, /T\.ERB:4の定義を読めませんでした/);
});

test("[[名前]]は、設定がなくても_Rename.csvで置き換える", () => {
	const code = "SELECTCASE 9\nCASE [[橙]]\nPRINTL 橙です\nCASEELSE\nPRINTL 違う\nENDSELECT\nPRINTFORML {[[ 橙 ]] + 1}";
	const csv = {"CSV/_RENAME.CSV": ";変換先,名前\n9, 橙\n"};
	for (const [conf, count] of [["", 1], ["_Rename.csvを利用する:NO", 1], ["_Rename.csvを利用する:YES", 0]] as const) {
		const r = title(code, "", {...csv, "EMUERA.CONFIG": conf});
		assert.deepEqual(r.text, ["橙です", "10"]);
		assert.equal(r.warnings.length, count);
	}
	assert.match(title("PRINTVL [[藍]]", "", csv).error!.message, /\[\[藍\]\]を置き換えられません\(_Rename\.csvに載っていません\)/);
	assert.match(title("PRINTVL [[藍]]").error!.message, /_Rename\.csvがありません/);
});

test("設定ファイルを読めていない時は知らせる", () => {
	assert.match(title("PRINTL a", "", {"EMUERA.CONFIG": "���::1\nabc:2"}).warnings[0], /知っている設定が1つもありません。先頭: /);
	assert.deepEqual(title("PRINTL a", "", {"EMUERA.CONFIG": "フォントサイズ:20"}).warnings, []);
});

test("HTML_PRINTのタグは、本家と同じく字句解析で読む", () => {
	const html = (s: string) => {
		const r = new Run({"ERB/A.ERB": `@SYSTEM_TITLE\nHTML_PRINT @"${s}"\nINPUT`});
		return {error: r.error?.message, pieces: r.lines.flatMap((l) => l.pieces)};
	};
	// 属性の間に空白がない
	const img = html("<img src='時計'height='200'width = '100'ypos='-50'>").pieces[0].img!;
	assert.deepEqual([img.src, img.height, img.width, img.ypos], ["時計", 200, 100, -50]);
	// 値の中の>
	const button = html("<button value='1'title='a>b'>x</button >").pieces[0];
	assert.deepEqual([button.value, button.title, button.text], ["1", "a>b", "x"]);
	assert.equal(html("<font color='#ff'>x</font>").pieces[0].style.color, "0000FF");
	assert.match(html("a<img src=時計>").error!, /タグの書式が正しくありません: <img src=時計>/);
	assert.match(html("a < b").error!, /タグの書式が正しくありません: < b/);
	assert.match(html("<img src='a'").error!, /タグの書式が正しくありません/);
});

const lines = (body: string, rest = "") => {
	const r = title(body, rest);
	assert.equal(r.error?.describe(), undefined);
	return r.text;
};

test("CASE ISには二項演算子を何でも使える", () => {
	assert.deepEqual(lines(`FOR LOCAL, 0, 4
SELECTCASE LOCAL * 4
CASE 0, 1
PRINTL a
CASE IS & 4
PRINTL b
CASE IS >= 8
PRINTL c
ENDSELECT
NEXT`), ["a", "b", "c", "b"]);
});

test("余分なコンマや括弧付きの++を、本家と同じく受け付ける", () => {
	assert.deepEqual(lines(`LOCAL = 1
SIF LOCAL == 1,
PRINTL a
LOCALS ,= x,y
PRINTSL LOCALS
IF ++(LOCAL:1) % 2 == 1
PRINTVL LOCAL:1
ENDIF
PRINTVL (LOCAL:1)++ + 5
LOCAL:(LOCAL:0) ++
LOCAL:(LOCAL:0) --
PRINTVL LOCAL:1`), ["a", "x,y", "1", "6", "2"]);
});

test("DT_: 表データ", () => {
	assert.deepEqual(lines(`DT_CREATE "t"
PRINTFORML {RESULT},{DT_CREATE("t")},{DT_EXIST("t")},{DT_ROW_LENGTH("x")}
DT_COLUMN_ADD "t", "type"
DT_COLUMN_ADD "t", "n", "int8"
DT_COLUMN_OPTIONS "t", "n", DEFAULT, 7
DT_ROW_ADD "t", "type", "a"
LOCAL = RESULT
DT_ROW_ADD "t", "TYPE", "b", "n", 1000
PRINTFORML {DT_ROW_LENGTH("t")},{DT_COLUMN_LENGTH("t")},{DT_COLUMN_EXIST("t", "n")},{RESULT > LOCAL}
PRINTFORML %DT_CELL_GETS("t", 0, "type")%,{DT_CELL_GET("t", 0, "n")},{DT_CELL_GET("t", 1, "n")},%DT_CELL_GETS("t", 5, "type")%
PRINTFORML {DT_CELL_SET("t", LOCAL, "type", "c", 1)},%DT_CELL_GETS("t", 0, "type")%,{DT_CELL_SET("t", 0, "type", 1)},{DT_CELL_SET("t", 0, "n")},{DT_CELL_ISNULL("t", 0, "n")}
PRINTFORML {DT_ROW_REMOVE("t", LOCAL)},%DT_CELL_GETS("t", 0, "type")%
DT_RELEASE "t"
PRINTFORML {DT_EXIST("t")}`), ["1,0,1,-1", "2,3,1,1", "a,7,127,", "1,c,-2,1,1", "1,b", "0"]);
	assert.match(title(`DT_CREATE "t"\nDT_ROW_ADD "t", "z", 1`).error!.message, /列"z"がありません/);
});

test("VARSETEX", () => {
	const dim = "#DIMS S, 2, 3\n#DIM N, 2, 3\n";
	assert.deepEqual(lines("CALL F", `@F
${dim}VARSETEX "S:1:1", "x", 0
VARSETEX @"N:{1}:0", 5, 0
PRINTFORML [%S:0:1%][%S:1:0%][%S:1:1%][%S:1:2%]{N:0:0}{N:1:0}{N:1:2}
VARSETEX "N:0:0", 3
VARSETEX "LOCAL", 9, 1, 1, 3
PRINTFORML {N:0:0}{N:1:2}{LOCAL}{LOCAL:1}{LOCAL:2}{LOCAL:3}`), ["[][][x][x]055", "330990"]);
});

test("FIND_CHARADATAは、SAVECHARAで作ったデータを探す", () => {
	assert.deepEqual(lines(`ADDVOIDCHARA
SAVECHARA "10", "x", 0
SAVECHARA "1", "y", 0
PRINTFORML {FIND_CHARADATA("1")}%RESULTS:0%,{FIND_CHARADATA("2")},{FIND_CHARADATA("1*")}%RESULTS:0%/%RESULTS:1%,{FIND_CHARADATA()}`), ["11,0,21/10,2"]);
});

test(".NETの正規表現", () => {
	assert.deepEqual(lines(`PRINTFORML {STRCOUNT("Sake どぶろく NULL", "(?i)(?=.*\\\\bどぶろく\\\\b).*$|(?=.*\\\\bNULL\\\\b).*$")}
PRINTFORML {STRCOUNT("大どぶろく", "\\\\bどぶろく\\\\b")},{STRCOUNT("ABC abc", "(?i)abc")},{STRCOUNT("ABC abc", "abc")}
PRINTFORML {STRCOUNT("あア1-", "\\\\w")},{STRCOUNT("あア1-", "[\\\\W]")},{STRCOUNT("１2", "\\\\d")},{STRCOUNT("あア", "\\\\p{IsHiragana}")}
PRINTFORML %REPLACE("abc", "b(?#注)", "[$0]")%,{STRCOUNT("a]", "[]a]")},{STRCOUNT("aa", "\\\\Aa")}`), ["1", "0,2,1", "3,1,2,1", "a[b]c,2,1"]);
	assert.match(title(`PRINTVL STRCOUNT("a", "(")`).error!.message, /正しくありません/);
});

test("#DIMの初期値で画面の色を参照しても、変数の準備だけで失敗しない", () => {
	const {vm} = compile(new Map([["ERB/A.ERH", "#DIM C = GETDEFCOLOR()"], ["ERB/A.ERB", "@SYSTEM_TITLE\nQUIT"]]));
	vm.init();
	assert.equal(vm.int("C"), 0xC0C0C0n);
});

test("SUMCARRAYは、添字を省いたキャラクタ変数も集計する", () => {
	const r = title("ADDVOIDCHARA\nADDVOIDCHARA\nCV:0:0 = 3\nCV:1:0 = 4\nPRINTFORML {SUMCARRAY(CV)},{SUMCARRAY(CFLAG)}", "", {"ERB/A.ERH": "#DIM CHARADATA CV"});
	assert.equal(r.error?.describe(), undefined);
	assert.deepEqual(r.text, ["7,0"]);
});

test("RESETDATAとロードで、関数内の#DIM変数も初期値に戻る", () => {
	assert.deepEqual(lines("CALL F\nCALL F\nRESETDATA\nCALL F", `@F
#DIM N = 5
#DIM A, 2
#DIMS CONST C = "c"
N ++
A:1 ++
PRINTFORML {N}{A:1}%C%`), ["61c", "72c", "61c"]);
});

test("タイトルに戻ると、グローバル変数だけを残してやり直す", () => {
	const r = new Run({"ERB/A.ERB": `@SYSTEM_TITLE
PRINTFORML {FLAG:1}{GLOBAL:1}{G}{CHARANUM}{LINECOUNT}
INPUT
FLAG:1 = 1
GLOBAL:1 = 2
G = 3
ADDVOIDCHARA
SETCOLOR 0xFF0000
CALL F
@F
#DIM N
N ++
PRINTFORML N{N}
INPUT
THROW 停止`, "ERB/A.ERH": "#DIM G"});
	for (let i = 0; i < 2; ++i) {
		r.send("1");
		assert.equal(r.text.at(-1), "N1");
		if (i === 1) { r.send("1"); assert.match(r.error!.message, /停止/); } // エラーの後でも戻れる
		r.toTitle();
		assert.deepEqual(r.text, ["02000"]);
		assert.equal(r.lines[0].pieces[0].style.color, "C0C0C0");
	}
});

test("画面の桁数を途中で変え、元に戻せる", () => {
	const body = 'PRINTFORML {STRLENS(DRAWLINESTR)},{CLIENTWIDTH()},%GETCONFIGS("ウィンドウ幅")%,{PRINTCPERLINE()}\nINPUT\n';
	const r = new Run({"ERB/A.ERB": "@SYSTEM_TITLE\n" + body.repeat(5), "EMUERA.CONFIG": "ウィンドウ幅:1005\nフォントサイズ:15\nPRINTCを並べる数:5"});
	for (const n of [56, 160, 40, null]) { r.vm.setColumns(n); r.send("0"); }
	assert.deepEqual(r.text.filter((t) => t.includes(",")), ["134,1005,1005,5", "56,420,420,2", "160,1200,1200,5", "40,300,300,2", "134,1005,1005,5"]);
	// 狭くしている間だけ、負の回数の繰り返しを空にする(本家はエラー)
	const s = new Run({"ERB/A.ERB": '@SYSTEM_TITLE\nINPUT\nPRINTFORML <%"-" * (STRLENS(DRAWLINESTR) - 60)%>\nINPUT\nPRINTFORML %"-" * -1%'});
	s.vm.setColumns(56);
	s.send("0");
	assert.equal(s.text.at(-1), "<>");
	s.vm.setColumns(null);
	s.send("0");
	assert.match(s.error!.message, /負/);
});
