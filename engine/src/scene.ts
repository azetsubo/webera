import {fail} from "./error";
import * as save from "./save";
import type {EraGenerator, Result} from "./statement";
import {input} from "./statement/commands";
import type VM from "./vm";

/** 次の画面へ移る(内部状態を含む) */
class Move { public constructor(public to: string) {} }
class Quit { public constructor(public restart: boolean) {} }

type Flow = EraGenerator<Move | Quit | null>;

/** 呼び出し結果とBEGINの予約を次の画面に変換する */
function settle(vm: VM, r: Result | null | false): Move | Quit | null {
	if (r && r.type === "quit") { return new Quit(r.restart ?? false); }
	if (r && r.type === "begin") { vm.nextBegin = null; return new Move(r.keyword); }
	if (vm.nextBegin !== null) { const to = vm.nextBegin; vm.nextBegin = null; return new Move(to); }
	return null;
}
function* call(vm: VM, name: string): Flow { return settle(vm, yield* vm.call(name)); }
function* event(vm: VM, name: string): Flow { return settle(vm, yield* vm.callEvent(name)); }
function* ask(vm: VM): EraGenerator<bigint> { return (yield* input(vm, {mode: "int", one: false})) as bigint; }

function clearVars(vm: VM, globals: string[], charas: string[]) {
	for (const n of globals) { vm.globalMap.get(n)!.clear(); }
	for (const c of vm.characterList) { for (const n of charas) { c.cell(vm.globalMap.get(n)!).clear(); } }
}
/** 無効な入力だった時に「無効な値です」と出して聞き直すか */
function retry(vm: VM): boolean {
	if (!vm.printer.lastTemp) { return false; }
	if (vm.printer.lastLineEmpty) { vm.printer.clear(2); vm.printer.temporary("無効な値です"); }
	return true;
}
function reject(vm: VM, message = "無効な値です") { vm.printer.clear(1); vm.printer.temporary(message); }

function* title(vm: VM): Flow {
	const own = yield* vm.call("SYSTEM_TITLE", true);
	if (own !== false) { return settle(vm, own) ?? fail("@SYSTEM_TITLEの終わりに達しました(BEGINが必要です)"); }
	const p = vm.printer;
	const gb = vm.code.csv.gamebase;
	p.rule(vm.config.drawLine);
	p.align = "CENTER";
	p.printLine(gb.title);
	if (gb.version !== 0) { p.printLine(gb.versionName || `${Math.floor(gb.version / 1000)}.${String(gb.version % 1000).padStart(gb.version % 10 === 0 ? 2 : 3, "0").slice(0, gb.version % 10 === 0 ? 2 : 3)}`); }
	if (gb.author) { p.printLine(gb.author); }
	if (gb.year) { p.printLine(`(${gb.year})`); }
	p.newline();
	if (gb.info) { p.printLine(gb.info); }
	p.align = "LEFT";
	p.rule(vm.config.drawLine);
	p.printLine(`[0] ${vm.config.title0}`);
	p.printLine(`[1] ${vm.config.title1}`);
	for (;;) {
		const v = yield* ask(vm);
		if (v === 0n) {
			vm.resetData();
			vm.addDefaultChara();
			p.rule(vm.config.drawLine);
			return new Move("FIRST");
		}
		if (v === 1n) {
			const r = yield* vm.call("TITLE_LOADGAME", true);
			return settle(vm, r === false ? yield* save.loadScreen(vm, true) : r) ?? new Move("TITLE");
		}
		reject(vm);
	}
}

function* simple(vm: VM, name: string): Flow {
	return (yield* event(vm, name)) ?? fail(`@${name}の終わりに達しました(BEGINが必要です)`);
}

/** ショップ画面。autoは「通常の流れで来たのでオートセーブする」 */
function* shop(vm: VM, auto: boolean, first: boolean): Flow {
	if (first) {
		// EVENTSHOP中のBEGINはオートセーブの後で有効になる
		const r = yield* vm.callEvent("EVENTSHOP");
		if (r !== null) { const m = settle(vm, r); if (m) { return m; } }
		const pending = vm.nextBegin;
		vm.nextBegin = null;
		if (vm.config.autoSave && auto) {
			const m = settle(vm, yield* save.autoSave(vm));
			if (m) { return m; }
		}
		if (pending !== null) { return new Move(pending); }
	}
	for (;;) {
		const m = yield* call(vm, "SHOW_SHOP");
		if (m) { return m; }
		for (;;) {
			const v = yield* ask(vm);
			const i = Number(v);
			if (i >= 0 && i < vm.config.maxShopItem) {
				if (!vm.onSale(i)) { reject(vm, "売っていません。"); continue; }
				const price = vm.int("ITEMPRICE", i);
				if (vm.int("MONEY") < price) { reject(vm, "お金が足りません。"); continue; }
				vm.set("MONEY", vm.int("MONEY") - price);
				vm.set("ITEM", vm.int("ITEM", i) + 1n, i);
				vm.set("BOUGHT", v);
				const m2 = yield* event(vm, "EVENTBUY");
				if (m2) { return m2; }
			} else {
				vm.setResult(v);
				const m2 = yield* call(vm, "USERSHOP");
				if (m2) { return m2; }
			}
			if (!retry(vm)) { break; }
		}
	}
}

function* train(vm: VM, mode: "begin" | "continue" | "do"): Flow {
	const names = vm.code.csv.names.get("TRAIN")!;
	const ids = [...names.keys()].filter((i) => names.get(i) !== "").sort((a, b) => a - b);
	let m: Move | Quit | null;
	if (mode === "begin") {
		for (const [n, v] of [["ASSIPLAY", 0n], ["PREVCOM", -1n], ["NEXTCOM", -1n]] as const) { vm.set(n, v); }
		clearVars(vm, ["TFLAG", "TSTR"], ["GOTJUEL", "TEQUIP", "EX", "PALAM", "SOURCE", "TCVAR"]);
		for (const c of vm.characterList) { vm.resetStain(c); }
		if ((m = yield* event(vm, "EVENTTRAIN"))) { return m; }
	}
	let redo = mode === "do";
	const afterUserCom = () => clearVars(vm, ["UP", "DOWN", "LOSEBASE"], ["DOWNBASE", "CUP", "CDOWN"]);

	for (;;) {
		let com = -1;
		let able: number[] = [];
		const next = vm.int("NEXTCOM");
		if (redo) {
			redo = false;
			afterUserCom();
			com = Number(vm.int("SELECTCOM"));
		} else if (next >= 0n) {
			com = Number(next);
			vm.set("SELECTCOM", next);
			vm.set("NEXTCOM", 0n);
		} else {
			vm.printer.skip = vm.trainQueue !== null;
			if ((m = yield* call(vm, "SHOW_STATUS"))) { return m; }
			able = [];
			let shown = 0;
			for (const [no, id] of ids.entries()) {
				const r = yield* vm.call(`COM_ABLE${id}`, true);
				if (r !== false && (m = settle(vm, r))) { return m; }
				if (r === false ? vm.config.comAble === 0 : vm.int("RESULT") === 0n) { continue; }
				able[no] = id;
				vm.printer.printC(`${names.get(id)!}[${String(no).padStart(3)}]`, true, String(no));
				if (++shown % vm.config.printCPerLine === 0) { vm.printer.newline(false); }
			}
			vm.printer.newline(false);
			if ((m = yield* call(vm, "SHOW_USERCOM"))) { return m; }
			vm.printer.skip = false;
			afterUserCom();
		}

		// 無効な入力ならここへ戻って聞き直す
		for (;;) {
			let finishedQueue = false;
			let waitEnd = false;
			if (com < 0) {
				let v: bigint;
				if (vm.trainQueue !== null && vm.trainCount < vm.trainQueue.length) {
					v = vm.trainQueue[vm.trainCount++];
					com = able.includes(Number(v)) ? Number(v) : -1;
					vm.printer.printLine(`＜コマンド連続実行中：${vm.trainCount}/${vm.trainQueue.length}＞`);
				} else {
					v = yield* ask(vm);
					com = able[Number(v)] ?? -1;
				}
				if (com < 0) {
					if (vm.trainQueue !== null) { vm.printer.printLine("コマンドを実行できませんでした"); }
					vm.setResult(v);
					if ((m = yield* call(vm, "USERCOM"))) { return m; }
				} else {
					vm.set("SELECTCOM", BigInt(com));
				}
			}
			if (com >= 0) {
				clearVars(vm, [], ["NOWEX"]);
				if ((m = yield* event(vm, "EVENTCOM"))) { return m; }
				if ((m = yield* call(vm, `COM${vm.int("SELECTCOM")}`))) { return m; }
				if (vm.int("RESULT") !== 0n) {
					if ((m = yield* call(vm, "SOURCE_CHECK"))) { return m; }
					clearVars(vm, [], ["SOURCE"]);
					waitEnd = true;
					if ((m = yield* event(vm, "EVENTCOMEND"))) { return m; }
				}
			}
			if (vm.trainQueue !== null && vm.trainCount >= vm.trainQueue.length) {
				vm.trainQueue = null;
				vm.printer.skip = false;
				finishedQueue = true;
				const r = yield* vm.call("CALLTRAINEND", true);
				if ((m = settle(vm, r))) { return m; }
			}
			if (vm.trainQueue === null && !finishedQueue && retry(vm)) { com = -1; continue; }
			if (waitEnd) { yield* vm.printer.request({type: "wait", force: false, anyKey: false}); }
			break;
		}
	}
}

function* ablup(vm: VM): Flow {
	let m: Move | Quit | null;
	for (;;) {
		if ((m = yield* call(vm, "SHOW_JUEL")) ?? (m = yield* call(vm, "SHOW_ABLUP_SELECT"))) { return m; }
		for (;;) {
			const v = yield* ask(vm);
			if (v >= 0n && v < 100n) {
				const r = yield* vm.call(`ABLUP${v}`, true);
				if (r === false) { reject(vm); continue; }
				if ((m = settle(vm, r))) { return m; }
			} else {
				vm.setResult(v);
				if ((m = yield* call(vm, "USERABLUP"))) { return m; }
			}
			if (!retry(vm)) { break; }
		}
	}
}

function* loaded(vm: VM): Flow {
	const r = yield* vm.call("SYSTEM_LOADEND", true);
	if (r !== false) { const m = settle(vm, r); if (m) { return m; } }
	return (yield* event(vm, "EVENTLOAD")) ?? new Move("SHOP_RESUME");
}

function* scene(vm: VM, name: string, auto: boolean): Flow {
	switch (name) {
		case "TITLE": return yield* title(vm);
		case "FIRST": return yield* simple(vm, "EVENTFIRST");
		case "SHOP": return yield* shop(vm, auto, true);
		case "SHOP_RESUME": return yield* shop(vm, false, false);
		case "TRAIN": return yield* train(vm, "begin");
		case "TRAIN_CONTINUE": return yield* train(vm, "continue");
		case "TRAIN_DO": return yield* train(vm, "do");
		case "AFTERTRAIN": return yield* simple(vm, "EVENTEND");
		case "ABLUP": return yield* ablup(vm);
		case "TURNEND": return yield* simple(vm, "EVENTTURNEND");
		case "DATALOADED": return yield* loaded(vm);
		default: return fail(`BEGINのキーワード"${name}"は未定義です`);
	}
}

/** 終了まで画面を切り替え続ける。戻り値は再起動の要求 */
export function* runScenes(vm: VM): EraGenerator<boolean> {
	let now = "TITLE";
	let auto = false;
	for (;;) {
		vm.unwind();
		vm.nextBegin = null;
		vm.printer.skip = false;
		vm.printer.align = "LEFT";
		if (!now.startsWith("TRAIN_")) { vm.trainQueue = null; }
		const r = yield* scene(vm, now, auto);
		if (r instanceof Quit) { return r.restart; }
		// @SYSTEM_TITLEやEVENTTURNENDなど「通常」の状態から来た時だけオートセーブする
		auto = ["TITLE", "FIRST", "AFTERTRAIN", "TURNEND"].includes(now);
		now = r!.to;
	}
}
