import assert from "node:assert/strict";
import {test} from "node:test";
import {imageSize, parseSprites, unsized} from "../app/sprites";
import {check, compile, type External, type GraphicsOp, place, type Sprite} from "../engine/src/index";
import {Run} from "./harness";

const file = (path: string, width: number, height: number): Sprite => ({x: 0, y: 0, width, height, source: {path}, src: {x: 0, y: 0, width, height}});
function run(body: string, external: Partial<External> = {}, header = ""): Run {
	return new Run({"ERB/A.ERB": `@SYSTEM_TITLE\n${body}\nQUIT\n`, "ERB/A.ERH": header}, undefined, external);
}
const ops = (r: Run) => r.outputs.flatMap((o): GraphicsOp[] => o.type === "graphics" ? [o.op] : []);
const values = (r: Run) => { assert.equal(r.error, undefined); return r.text; };

test("GCREATEで作った画像の状態", () => {
	const r = run(`PRINTFORML {GCREATED(1)},{GWIDTH(1)}
GCREATE 1, 180, 90
PRINTFORML {RESULT},{GCREATED(1)},{GWIDTH(1)},{GHEIGHT(1)},{GCREATE(1, 5, 5)}
GDISPOSE 1
PRINTFORML {RESULT},{GCREATED(1)},{GDISPOSE(1)},{GCLEAR(1, 0)},{GFILLRECTANGLE(1, 0, 0, 1, 1)}`);
	assert.deepEqual(values(r), ["0,0", "1,1,180,90,0", "1,0,0,0,0"]);
	assert.deepEqual(ops(r), [{op: "create", g: 1, width: 180, height: 90}, {op: "dispose", g: 1}]);
	assert.match(run("GCREATE -1, 1, 1").error!.message, /負の値/);
	assert.match(run("GCREATE 1, 0, 1").error!.message, /幅/);
	assert.match(run("GCREATE 1, 1, 8193").error!.message, /高さ/);
	assert.match(run("GCREATE 1, 1, 1\nGCLEAR 1, -1").error!.message, /色/);
});

test("塗りつぶしと画像どうしの描画", () => {
	const r = run(`GCREATE 1, 10, 10
GCREATE 2, 20, 20
GCLEAR 1, 0x80FF0000
GFILLRECTANGLE 1, 1, 2, 3, 4
GSETBRUSH 1, 0xFF00FF00
GFILLRECTANGLE 1, 1, 2, 3, 4
GSETCOLOR 1, 0xFFFFFFFF, 9, 9
PRINTVL GSETCOLOR(1, 0, 10, 0)
GDRAWG 2, 1, 0, 0, 20, 20, 10, 0, -10, 10
PRINTFORML {RESULT},{GDRAWG(2, 3, 0, 0, 1, 1, 0, 0, 1, 1)}`);
	assert.deepEqual(values(r), ["0", "1,0"]);
	const rect = {x: 1, y: 2, width: 3, height: 4};
	assert.deepEqual(ops(r).slice(2), [
		{op: "clear", g: 1, color: 0x80FF0000}, {op: "fill", g: 1, color: 0xFF000000, rect}, {op: "fill", g: 1, color: 0xFF00FF00, rect},
		{op: "clear", g: 1, color: 0xFFFFFFFF, rect: {x: 9, y: 9, width: 1, height: 1}},
		{op: "draw", g: 2, source: {g: 1}, dest: {x: 0, y: 0, width: 20, height: 20}, src: {x: 10, y: 0, width: -10, height: 10}},
	]);
	assert.match(run("GCREATE 1, 1, 1\nGDRAWG 1, 1, 0, 0, 0, 1, 0, 0, 1, 1").error!.message, /範囲外/);
});

test("CSVのスプライトを色を変えて重ねる", () => {
	const sprites: [string, Sprite][] = [["体", file("RESOURCES/A.PNG", 30, 40)]];
	const r = run(`CM:2:1:1 = 128
CM:2:4:0 = -64
GCREATE 1, 60, 60
PRINTFORML {GDRAWSPRITE(1, "体")},{GDRAWSPRITE(1, "体", 5, 6)},{GDRAWSPRITE(1, "体", 1, 2, 3, 4, CM:2:0:0)},{GDRAWSPRITE(1, "無い")}`, {sprites}, "#DIM CM, 3, 5, 5");
	assert.deepEqual(values(r), ["1,1,1,0"]);
	const draws = ops(r).slice(1) as Extract<GraphicsOp, {op: "draw"}>[];
	assert.deepEqual(draws.map((d) => Object.values(d.dest)), [[0, 0, 30, 40], [5, 6, 30, 40], [1, 2, 3, 4]]);
	assert.deepEqual(draws[0].source, {path: "RESOURCES/A.PNG"});
	assert.equal(draws[0].matrix, undefined);
	assert.deepEqual([draws[2].matrix!.length, draws[2].matrix![6], draws[2].matrix![20]], [25, 0.5, -0.25]);
	assert.match(run('GCREATE 1, 1, 1\nGDRAWSPRITE 1, "体", 0, 0, 1, 1, CM:0:1:0', {sprites}, "#DIM CM, 3, 5, 5").error!.message, /カラーマトリクス/);
});

test("SPRITECREATEとSPRITEDISPOSE", () => {
	const r = run(`GCREATE 1, 10, 20
PRINTFORML {SPRITECREATED("X")},{SPRITECREATE("X", 1)},{SPRITECREATE("x", 1)},{SPRITECREATED("x")},{SPRITEWIDTH("X")},{SPRITEHEIGHT("X")},{SPRITECREATE("Y", 9)}
SPRITESETPOS "X", 3, 4
SPRITEMOVE "X", 1, -1
PRINTFORML {SPRITEPOSX("X")},{SPRITEPOSY("X")}
GDISPOSE 1
PRINTFORML {SPRITECREATED("X")},{SPRITEDISPOSE("X")}
GCREATE 1, 5, 5
PRINTFORML {SPRITECREATED("X")},{SPRITEDISPOSE("X")},{SPRITECREATED("X")}
SPRITECREATE "Z", 1, 4, 0, -3, 2
PRINTFORML {SPRITEWIDTH("Z")},{SPRITEDISPOSEALL(0)},{SPRITECREATED("Z")},{SPRITECREATED("体")}
PRINTFORML {SPRITEDISPOSEALL(1)},{SPRITECREATED("体")}`, {sprites: [["体", file("A", 1, 1)]]});
	assert.deepEqual(values(r), ["0,1,0,1,10,20,0", "4,3", "0,0", "1,1,0", "3,1,0,1", "1,0"]);
	assert.match(run('GCREATE 1, 5, 5\nSPRITECREATE "A", 1, 5, 0, 1, 1').error!.message, /範囲外/);
});

test("表示した画像は、その時点のスプライトに結び付く", () => {
	const r = run(`GCREATE 1, 10, 10
SPRITECREATE "X", 1
HTML_PRINT "<img src='X'><img src='無い'>"
SPRITEDISPOSE "X"
SPRITECREATE "X", 1, 0, 0, 5, 5
PRINT_IMG "x"
PRINTL
PRINT_IMG "X"
PRINTL
INPUT`);
	const keys = r.lines.map((l) => l.pieces.map((p) => p.img!.sprite));
	assert.deepEqual(keys, [[1, undefined], [2], [2]]);
	assert.deepEqual(r.outputs.map((o) => o.type === "graphics" ? `${o.op.op}${o.op.op === "sprite" ? o.op.key + (o.op.sprite ? "" : "x") : ""}` : o.type).slice(2),
		["create", "sprite1", "content", "sprite1x", "sprite2", "content", "content"]);
	// タイトルに戻ると、作った画像はなくなる
	r.outputs = [];
	r.toTitle();
	assert.equal(r.error, undefined);
	assert.deepEqual(r.lines.map((l) => l.pieces.map((p) => p.img!.sprite)), [[3, undefined], [4], [4]]);
});

test("GCREATEFROMFILEは大きさの分かる画像だけを読む", () => {
	const imageSize = (p: string) => ({"RESOURCES/A/B.PNG": {width: 7, height: 8}, "C.PNG": {width: 1, height: 2}, "RESOURCES/BIG.PNG": {width: 9000, height: 1}})[p];
	const r = run(`PRINTFORML {GCREATEFROMFILE(1, "a\\\\x\\\\..\\\\b.png")},{GWIDTH(1)},{GCREATEFROMFILE(1, "a/b.png")},{GCREATEFROMFILE(2, "c.png")},{GCREATEFROMFILE(2, "c.png", 1)},{GCREATEFROMFILE(3, "big.png")},{GCREATEFROMFILE(3, "../../c.png")}`, {imageSize});
	assert.deepEqual(values(r), ["1,7,0,0,1,0,0"]);
	const all = {x: 0, y: 0, width: 7, height: 8};
	assert.deepEqual(ops(r).slice(0, 2), [{op: "create", g: 1, width: 7, height: 8}, {op: "draw", g: 1, source: {path: "RESOURCES/A/B.PNG"}, src: all, dest: all}]);
});

test("アニメーションのスプライト", () => {
	let now = 1000;
	const r = run(`GCREATE 1, 20, 10
GCREATE 2, 40, 40
PRINTFORML {SPRITEANIMECREATE("A", 10, 10)},{SPRITEANIMECREATE("A", 10, 10)},{SPRITECREATED("A")}
PRINTFORML {SPRITEANIMEADDFRAME("A", 1, 0, 0, 10, 10, 0, 0, 100)},{SPRITEANIMEADDFRAME("A", 1, 10, 0, 10, 10, 5, 0, 200)},{SPRITEANIMEADDFRAME("A", 1, 15, 0, 10, 10, 0, 0, 200)}
SETANIMETIMER 50
GDRAWSPRITE 2, "A", 0, 0, 20, 20
INPUT
GDRAWSPRITE 2, "A", 0, 0, 20, 20
INPUT
GDRAWSPRITE 2, "A"`, {getTime: () => now});
	now += 150;
	r.send("0");
	now += 200;
	r.send("0");
	assert.deepEqual(values(r), ["1,0,1", "1,1,0", "0", "0"]);
	assert.deepEqual(ops(r)[2], {op: "timer", ms: 50});
	const draws = ops(r).slice(3) as Extract<GraphicsOp, {op: "draw"}>[];
	assert.deepEqual(draws.map((d) => [d.src.x, d.src.width, ...Object.values(d.dest)]), [[0, 10, 0, 0, 20, 20], [10, 5, 10, 0, 10, 20], [0, 10, 0, 0, 10, 10]]);
});

test("位置をずらしたスプライトは、表示する大きさに合わせて動く", () => {
	const s: Sprite = {...file("A", 10, 10), x: 2, y: -1, width: 20, height: 10};
	assert.deepEqual(place(s, {x: 100, y: 100, width: 40, height: 20})!.dest, {x: 104, y: 98, width: 20, height: 20});
});

test("resourcesのCSVを読む", () => {
	const csv = `;コメント
全体,a.png
切り抜き, sub\\b.png ,1,2,30,40,5,6,100,60,80
負,a.png,0,0,-1,1
無い,none.png
動く,ANIME,10,10
動く,a.png,0,0,10,10,0,0,250
動く,a.png,10,0,10,10
静止,a.png,0,0,5,5
動く,a.png,0,0,3,3
全体,a.png,0,0,1,1`;
	const code = new Map([["RESOURCES/X/L.CSV", new TextEncoder().encode(csv)]]);
	assert.deepEqual([...unsized(code)], ["RESOURCES/X/A.PNG", "RESOURCES/X/NONE.PNG"]);
	const m = parseSprites(code, (p) => !p.includes("NONE"), () => ({width: 70, height: 80}));
	assert.deepEqual([...m.keys()], ["全体", "切り抜き", "動く", "静止"]);
	assert.deepEqual(m.get("全体"), file("RESOURCES/X/A.PNG", 70, 80));
	assert.deepEqual(m.get("切り抜き"), {x: 5, y: 6, width: 60, height: 80, source: {path: "RESOURCES/X/SUB/B.PNG"}, src: {x: 1, y: 2, width: 30, height: 40}});
	assert.deepEqual(m.get("動く")!.frames!.map((f) => [f.src.x, f.delay]), [[0, 250], [10, 1000]]);
});

test("画像の先頭から大きさを読む", () => {
	const bytes = (s: string) => { const b = new Uint8Array(32); b.set(Buffer.from(s, "latin1")); return b; };
	assert.deepEqual(imageSize(bytes("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x02\x1c\0\0\x01\x68")), {width: 540, height: 360});
	assert.deepEqual(imageSize(bytes("GIF89a\x05\x01\x06\0")), {width: 261, height: 6});
	assert.deepEqual(imageSize(bytes("RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0\x09\0\0\x13\0\0")), {width: 10, height: 20});
	assert.equal(imageSize(bytes("\xff\xd8\xff")), null);
});

test("互換チェックで、描画の命令は未対応に数えない", () => {
	const {vm} = compile(new Map([["ERB/A.ERB", '@SYSTEM_TITLE\nGCREATE 1, 1, 1\nGDRAWSPRITE 1, "A"\nGDRAWLINE 1, 0, 0, 1, 1\n']]));
	assert.deepEqual(check(vm).map((p) => [p.level, p.line.line + 1]), [["limited", 4]]);
});
