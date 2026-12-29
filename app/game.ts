import type {Output, Reply, Request} from "../engine/src/index";
import {Screen} from "./screen";
import {type GameInfo, loadAsset, updateGame} from "./storage";
import {refresh} from "./update";
import type {FromWorker, ToWorker} from "./worker";

const $ = <T extends HTMLElement>(s: string, root: ParentNode = document) => root.querySelector<T>(s)!;

/** 要素の文字をコピーする。HTTPSでない時はclipboardが使えないので、選択してコピーする */
async function copyText(el: HTMLElement): Promise<boolean> {
	try { await navigator.clipboard.writeText(el.textContent!); return true; } catch { /* 下の方法を試す */ }
	getSelection()?.selectAllChildren(el);
	return document.execCommand("copy");
}

/** 1つのゲームを実行する画面 */
export class Game {
	private worker!: Worker;
	private screen!: Screen;
	private request: Request | null = null;
	private timer = 0;
	private skip = false;
	/** スキップの固定。入力の画面が出てもスキップを切らない */
	private locked = false;
	/** 読み込みが終わると入る。タイトルに戻る時に使い回す */
	private loaded?: Extract<FromWorker, {type: "ready"}>;
	/** タイトルに戻る指示を出し、エンジンの返事を待っている間のタイマー */
	private returning = 0;
	private audio = {bgm: new Audio(), se: new Audio()};
	private history: string[] = [];
	private at = 0;
	private abort = new AbortController();
	private view = $("#view");
	private input = $<HTMLInputElement>("#input");
	private status = $("#status");
	private keys = $("#keys");

	public constructor(private info: GameInfo, private leave: () => void) {
		const on = (target: EventTarget, type: string, f: (e: never) => void) =>
			target.addEventListener(type, f as EventListener, {signal: this.abort.signal});
		on($("#form"), "submit", (e: Event) => { e.preventDefault(); this.submit(this.input.value); });
		on(this.view, "click", (e: MouseEvent) => this.click(e, 1));
		on(this.view, "contextmenu", (e: MouseEvent) => {
			// エラー文や選択中の文字では、コピーできるように通常のメニューを出す
			if ((e.target as Element).closest(".error") || String(getSelection()) !== "") { return; }
			e.preventDefault();
			if (this.locked) { this.setSkip(false); return; }
			this.setSkip(true);
			this.click(e, 2);
		});
		on(this.keys, "click", (e: MouseEvent) => {
			const b = (e.target as Element).closest("button");
			if (b && this.request?.type === "input") { this.input.value = ""; this.reply({text: b.textContent!, clicked: 1}); }
		});
		// 短く押すと切り替え、長押しで固定。長押しの後に来るclickでは切り替えない
		let hold = 0;
		let held = false;
		on($("#skip"), "pointerdown", (e: PointerEvent) => {
			clearTimeout(hold);
			held = false;
			if (e.button !== 0 || this.locked) { return; }
			hold = window.setTimeout(() => { held = true; this.setSkip(true, true); }, 500);
		});
		for (const type of ["pointerup", "pointerleave", "pointercancel"]) { on($("#skip"), type, () => clearTimeout(hold)); }
		on($("#skip"), "contextmenu", (e: Event) => e.preventDefault());
		on($("#skip"), "click", (e: MouseEvent) => {
			if (held && e.detail !== 0) { held = false; return; }
			this.setSkip(!this.skip);
		});
		on($("#larger"), "click", () => this.zoom(1.15));
		on($("#smaller"), "click", () => this.zoom(1 / 1.15));
		on($("#wrap"), "click", () => { this.screen.setWrap(!this.screen.wrap); this.buttons(); this.screen.bottom(); });
		on($("#columns"), "click", () => {
			this.info.fitColumns = !this.info.fitColumns;
			void updateGame(this.info.id, {fitColumns: this.info.fitColumns});
			this.screen.setAuto(this.info.fitColumns);
			this.buttons();
			this.screen.bottom();
			this.status.textContent = (this.info.fitColumns ? `桁数を画面に合わせます(${this.screen.columns ?? "-"}桁)` : "桁数をゲームの指定どおりにします") + "。次に表示される行から変わります";
		});
		on($("#totitle"), "click", () => { if (confirm("タイトル画面に戻りますか？\n(セーブしていない進行は失われます)")) { this.toTitle(); } });
		on($("#restart"), "click", () => { if (confirm("ゲームを最初から起動し直しますか？\n(セーブしていない進行は失われます)")) { this.start(); } });
		on($("#quit"), "click", () => { if (confirm("ゲームを終了して一覧に戻りますか？\n(セーブしていない進行は失われます)")) { this.close(); } });
		on($("#debugclose"), "click", () => { $("#debug").hidden = true; });
		on($("#showdebug"), "click", () => { $("#debug").hidden = !$("#debug").hidden; });
		on(document, "keydown", (e: KeyboardEvent) => this.key(e));
		this.start();
	}

	private start(): void {
		this.stop();
		if (refresh()) { return; }
		this.loaded = undefined;
		$("#debugtext").textContent = "";
		$("#showdebug").hidden = true;
		this.clear();
		this.worker = new Worker("worker.js", {type: "module"});
		this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
			// 画面側で失敗した時も、真っ黒なままにせず理由を出す
			try { this.receive(e.data); } catch (err) { this.fail("画面の表示に失敗しました: " + String((err as Error).stack ?? err)); }
		};
		this.worker.onerror = (e) => this.fail(e.message || "エンジンを起動できませんでした");
		this.send({type: "start", id: this.info.id});
	}
	/** 画面と入力待ちを最初の状態に戻す */
	private clear(): void {
		const log = $("#log");
		log.replaceChildren();
		(this.screen as Screen | undefined)?.dispose();
		$("#debug").hidden = true;
		this.request = null;
		this.input.value = "";
		this.status.textContent = "";
		this.showKeys([]);
		this.setSkip(false);
		this.screen = new Screen(this.view, log, this.info.id, this.info.fitColumns ?? false, (columns) => this.send({type: "columns", columns}));
		this.buttons();
	}
	/** ファイルを読み込み直さずにタイトル画面へ戻る。エラーで止まった後でも使える */
	private toTitle(): void {
		if (!this.loaded) { this.start(); return; }
		clearInterval(this.timer);
		clearTimeout(this.returning);
		for (const a of Object.values(this.audio)) { a.pause(); }
		this.clear();
		this.screen.setup(this.loaded.settings);
		// スクリプトが無限ループしているなどで返事がなければ、起動からやり直す
		this.returning = window.setTimeout(() => this.start(), 5000);
		this.send({type: "title"});
	}
	private stop(): void {
		clearInterval(this.timer);
		clearTimeout(this.returning);
		this.returning = 0;
		(this.worker as Worker | undefined)?.terminate();
		for (const a of Object.values(this.audio)) { a.pause(); }
	}
	private close(): void { this.stop(); this.screen.dispose(); this.abort.abort(); this.leave(); }
	private send(m: ToWorker): void { this.worker.postMessage(m); }

	private receive(m: FromWorker): void {
		if (m.type === "title") { clearTimeout(this.returning); this.returning = 0; return; }
		if (this.returning !== 0 && m.type !== "savefailed") { return; } // 戻る前の画面の分
		switch (m.type) {
			case "progress": this.status.textContent = m.text; break;
			case "ready":
				this.loaded = m;
				this.status.textContent = "";
				this.screen.setup(m.settings);
				this.send({type: "begin"});
				if (m.warnings.length > 0) { this.debug(`読み込み時の警告 ${m.warnings.length}件\n` + m.warnings.slice(0, 300).join("\n")); }
				break;
			case "output": this.screen.apply(m.out, (o) => this.other(o)); break;
			case "request": this.wait(m.request); break;
			case "savefailed": this.debug("セーブデータを保存できませんでした: " + m.message); alert("セーブデータを端末に保存できませんでした。空き容量を確認してください。"); break;
			case "end": if (m.restart) { this.start(); } else { this.finish("ゲームが終了しました"); } break;
			case "error": this.fail(m.message);
		}
	}
	private finish(text: string): void {
		this.request = null;
		this.setSkip(false);
		this.showKeys([]);
		this.status.textContent = text;
		this.screen.bottom();
	}
	private fail(message: string): void {
		const box = document.createElement("div");
		box.className = "error";
		const pre = document.createElement("pre");
		pre.textContent = "エラーで停止しました\n" + message;
		const copy = document.createElement("button");
		copy.type = "button";
		copy.textContent = "エラーをコピー";
		copy.addEventListener("click", () => void copyText(pre).then((ok) => { copy.textContent = ok ? "コピーしました" : "コピーできません。文字を選択してください"; }));
		box.append(pre, copy);
		$("#log").append(box);
		this.finish("エラーで停止しました");
	}
	private debug(text: string): void {
		$("#debugtext").textContent += text + "\n";
		$("#showdebug").hidden = false;
	}
	private other(o: Output): void {
		if (o.type === "title") { document.title = o.value || this.info.title; }
		if (o.type === "debug") { this.debug(o.value); }
		if (o.type === "sound") { void this.sound(o.action, o.value); }
	}
	private async sound(action: string, value: string): Promise<void> {
		const a = action.includes("bgm") ? this.audio.bgm : this.audio.se;
		if (action.endsWith("volume")) { a.volume = Math.max(0, Math.min(1, Number(value) / 100)); return; }
		a.pause();
		if (action.startsWith("stop")) { return; }
		const blob = await loadAsset(this.info.id, "SOUND/" + value.replace(/\\/g, "/").toUpperCase());
		if (!blob) { return; }
		URL.revokeObjectURL(a.src);
		a.src = URL.createObjectURL(blob);
		a.loop = action === "bgm";
		a.play().catch(() => { /* 操作前の自動再生はブラウザに止められる */ });
	}

	private wait(r: Request): void {
		this.request = r;
		clearInterval(this.timer);
		if (r.type === "wait") {
			if (this.skip && !r.force) { this.reply({text: ""}); return; }
			this.showKeys([]);
			this.status.textContent = r.timeout !== undefined && r.force ? "" : "▼ 画面をタップ / Enterで次へ";
		} else {
			if (!this.locked) { this.setSkip(false); }
			this.screen.activate(r.keep ?? false);
			this.showKeys(this.screen.numbers());
			this.status.textContent = r.mode === "int" ? "数字を入力するか、選択肢をタップ" : "文字を入力";
			this.input.inputMode = r.mode === "int" ? "numeric" : "text";
			// スマートフォンでは勝手にキーボードを出さない
			if (matchMedia("(pointer: fine)").matches) { this.input.focus({preventScroll: true}); }
		}
		this.screen.bottom();
		if (r.timeout !== undefined) {
			const end = performance.now() + r.timeout;
			const show = r.type === "input" && r.showTime;
			const tick = () => {
				const rest = end - performance.now();
				if (rest <= 0) { this.reply(null); }
				else if (show) { this.status.textContent = `残り ${(rest / 1000).toFixed(1)}秒`; }
			};
			this.timer = window.setInterval(tick, Math.min(100, Math.max(10, r.timeout)));
		}
	}
	/** 画面下の番号ボタン。タッチ操作の端末でだけ見える(style.css) */
	private showKeys(values: string[]): void {
		this.keys.replaceChildren(...values.map((v) => {
			const b = document.createElement("button");
			b.type = "button";
			b.textContent = v;
			return b;
		}));
		this.keys.hidden = values.length === 0;
		this.keys.scrollTop = 0;
	}
	private reply(reply: Reply): void {
		const r = this.request;
		if (!r) { return; }
		clearInterval(this.timer);
		this.request = null;
		this.status.textContent = "";
		if (r.type === "input") { this.screen.advance(); }
		this.send({type: "reply", reply});
	}
	private submit(text: string): void {
		const r = this.request;
		if (!r) { return; }
		if (r.type === "wait") {
			if (!(r.force && r.timeout !== undefined)) { this.reply({text: ""}); }
			return;
		}
		if (r.mode === "int") {
			text = text.normalize("NFKC").trim();
			if (text === "" ? !r.hasDefault : !/^[+-]?\d+$/.test(text)) { this.input.select(); return; }
		}
		if (text !== "" && this.history[this.history.length - 1] !== text) { this.history.push(text); }
		this.at = this.history.length;
		this.input.value = "";
		this.reply({text});
	}
	private click(e: MouseEvent, mouse: number): void {
		const r = this.request;
		if (!r || String(getSelection()) !== "") { return; }
		const b = (e.target as Element).closest<HTMLElement>(".button.on");
		if (r.type === "wait") { this.submit(""); return; }
		if (b && mouse === 1) {
			if (r.mode === "int" && !/^[+-]?\d+$/.test(b.dataset.value!)) { return; }
			this.input.value = "";
			this.reply({text: b.dataset.value!, clicked: 1});
		} else if (r.mouse) {
			this.reply({text: "", clicked: mouse});
		}
	}
	private key(e: KeyboardEvent): void {
		if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) { return; }
		const typing = document.activeElement === this.input;
		if (this.request?.type === "wait" && (e.key === "Enter" || this.request.anyKey)) { e.preventDefault(); if (!e.repeat || this.skip) { this.submit(""); } return; }
		if (e.key === "Escape") { this.setSkip(!this.skip); return; }
		if (typing && (e.key === "ArrowUp" || e.key === "ArrowDown") && this.history.length > 0) {
			e.preventDefault();
			this.at = Math.max(0, Math.min(this.history.length, this.at + (e.key === "ArrowUp" ? -1 : 1)));
			this.input.value = this.history[this.at] ?? "";
			return;
		}
		if (!typing && e.key.length === 1 && this.request && !(document.activeElement instanceof HTMLButtonElement && e.key === " ")) { this.input.focus({preventScroll: true}); }
		if (!typing && e.key === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) { this.submit(this.input.value); }
	}
	private zoom(f: number): void { this.screen.setZoom(this.screen.zoom * f); this.screen.bottom(); }
	private buttons(): void {
		$("#wrap").setAttribute("aria-pressed", String(this.screen.wrap));
		$("#columns").setAttribute("aria-pressed", String(this.info.fitColumns ?? false));
	}
	private setSkip(on: boolean, lock = false): void {
		this.skip = on;
		this.locked = lock;
		const b = $("#skip");
		b.setAttribute("aria-pressed", String(on));
		b.classList.toggle("locked", lock);
		b.textContent = lock ? "スキップ固定" : "スキップ";
		if (on && this.request?.type === "wait" && !this.request.force) { this.submit(""); }
	}
}
