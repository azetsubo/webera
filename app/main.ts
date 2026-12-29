import {exportNotice, storageNotice} from "./backup";
import {convertSave, textName} from "./emuerasave";
import {Game} from "./game";
import {fromFolder, fromZip, install, locate} from "./importer";
import {deleteGame, type Files, type GameInfo, gamesWithSaves, listGames, loadSaves, putSave, updateGame} from "./storage";
import {decodeText} from "./text";
import {during, refresh, watch} from "./update";
import type {FromWorker, ToWorker} from "./worker";

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const message = (t: string, error = false) => { $("#message").textContent = t; $("#message").classList.toggle("bad", error); };

function button(text: string, f: () => void, cls = ""): HTMLButtonElement {
	const b = document.createElement("button");
	b.type = "button";
	b.textContent = text;
	b.className = cls;
	b.onclick = f;
	return b;
}

/** 読み込めない時は、ゲームがないように見せず、理由を出す */
async function render(): Promise<void> {
	const failed = $("#failed");
	const show = (reason: string) => {
		$("#failedtext").textContent = `ゲームの一覧を読み込めませんでした: ${reason}\n` +
			"ゲームとセーブデータは残っている可能性があります。サイトデータの削除はせず、もう一度読み込むか、ブラウザや端末を再起動してください。";
		failed.hidden = false;
		$("#empty").hidden = true;
	};
	const slow = setTimeout(() => show("端末からの応答がありません"), 8000);
	try {
		await list();
		failed.hidden = true;
	} catch (e) {
		$("#games").replaceChildren();
		show((e as Error | null)?.message || String(e));
	} finally {
		clearTimeout(slow);
	}
	await protection();
}

/** データが自動で消されないよう保護されているかと、残りの容量を出す */
async function protection(ask = false): Promise<void> {
	const s = navigator.storage as StorageManager | undefined;
	try {
		let safe = await s?.persisted?.();
		// ホーム画面から開いた時は認められやすく、確認も出ないことが多いので、自動で頼む
		if (safe === false && (ask || matchMedia("(display-mode: standalone)").matches)) { safe = await s!.persist(); }
		const e = await s?.estimate?.();
		const n = storageNotice(safe, e?.usage, e?.quota);
		$("#storagetext").textContent = n.text + (ask && !safe ? "\nブラウザに保護を断られました。ブラウザのメニューから「ホーム画面に追加」し、そのアイコンから開くと認められやすくなります。" : "");
		$("#storage").classList.toggle("warn", n.warn);
		$("#protect").hidden = safe !== false;
	} catch {
		$("#storagetext").textContent = storageNotice(undefined).text;
		$("#protect").hidden = true;
	}
}

async function list(): Promise<void> {
	const [games, saved] = await Promise.all([listGames(), gamesWithSaves()]);
	$("#games").replaceChildren(...games.map((g) => {
		const li = document.createElement("li");
		const play = button(g.title, () => void open(g), "play");
		const info = document.createElement("small");
		info.textContent = `${g.files}ファイル / ${(g.bytes / 1048576).toFixed(1)}MB` + (g.played ? ` / 最終プレイ ${new Date(g.played).toLocaleString("ja-JP")}` : "");
		const tools = document.createElement("div");
		tools.className = "tools";
		tools.append(
			button("セーブをエクスポート", () => void during(() => exportSaves(g))), button("セーブをインポート", () => importSaves(g)),
			button("削除", () => void remove(g), "danger"),
		);
		const n = exportNotice(g, saved.has(g.id), Date.now());
		const backup = document.createElement("small");
		backup.textContent = n?.text ?? "";
		backup.className = n?.warn ? "backup warn" : "backup";
		backup.hidden = !n;
		li.append(play, info, backup, tools);
		return li;
	}));
	$("#empty").hidden = games.length > 0;
}

async function open(g: GameInfo): Promise<void> {
	g = {...g, played: Date.now()};
	try {
		await updateGame(g.id, {played: g.played});
	} catch (e) { message(`「${g.title}」を開けませんでした: ${(e as Error).message}`, true); return; }
	document.body.dataset.page = "game";
	document.title = g.title;
	new Game(g, () => {
		document.body.dataset.page = "library";
		document.title = "webera";
		if (!refresh()) { void render(); }
	});
}

const add = (read: () => Promise<Files>, name: string) => during(() => addFiles(read, name));
async function addFiles(read: () => Promise<Files>, name: string): Promise<void> {
	try {
		message(`「${name}」を取り込んでいます…`);
		const files = await read();
		void navigator.storage?.persist?.();
		const info = await install(files, name);
		const note = [...locate(files).keys()].some((k) => /^(EMUERA|CSV\/_?DEFAULT)\.CONFIG$/.test(k)) ? "" :
			"。emuera.configが入っていないため、文字の大きさや画面幅などは既定値になります";
		const same = (await listGames()).find((g) => g.title === info.title && g.id !== info.id);
		if (same && confirm(`「${info.title}」は既に登録されています。\nセーブデータを残したまま、新しい内容に更新しますか？\n(キャンセルすると別のゲームとして追加します)`)) {
			await deleteGame(info.id);
			await install(files, name, same);
			message(`「${info.title}」を更新しました${note}`);
		} else {
			message(`「${info.title}」を追加しました${note}`);
		}
	} catch (e) {
		message((e as Error).name === "QuotaExceededError" ? "端末の空き容量が足りません" : (e as Error).message, true);
	}
	await render();
}

async function remove(g: GameInfo): Promise<void> {
	if (!confirm(`「${g.title}」とセーブデータを、この端末から削除します。元に戻せません。よろしいですか？`)) { return; }
	try {
		await deleteGame(g.id);
		message(`「${g.title}」を削除しました`);
	} catch (e) { message(`「${g.title}」を削除できませんでした: ${(e as Error).message}`, true); }
	await render();
}

async function exportSaves(g: GameInfo): Promise<void> {
	let saves: Map<string, string>;
	try { saves = await loadSaves(g.id); } catch (e) { message(`セーブデータを読み込めませんでした: ${(e as Error).message}`, true); return; }
	if (saves.size === 0) { message("セーブデータはまだありません"); return; }
	const at = Date.now();
	const name = g.title.replace(/[\\/:*?"<>|]/g, "_");
	message("セーブデータを変換しています…");
	try {
		const {zip, count} = await convertAll(g.id);
		download(new Blob([zip], {type: "application/zip"}), `${name}_sav.zip`);
		message(`${count}件を、Emueraでも使える形式のZIPにしました`);
	} catch (e) {
		// ゲームを解析できない時も、セーブだけは取り出せるようにする
		download(new Blob([JSON.stringify({format: "webera-saves", title: g.title, files: Object.fromEntries(saves)})], {type: "application/json"}), `${name}_save.json`);
		message(`.savに変換できなかったため、webera専用の形式で保存しました: ${(e as Error).message}`, true);
	}
	// 変換中に増えたセーブは入っていないので、読み込んだ時刻を記録する
	await updateGame(g.id, {exported: at}).catch(() => { /* 催促の表示が変わらないだけ */ });
	if (document.body.dataset.page === "library") { await render(); }
}
function convertAll(id: string): Promise<{zip: Uint8Array<ArrayBuffer>; count: number}> {
	const worker = new Worker("worker.js", {type: "module"});
	return new Promise<{zip: Uint8Array<ArrayBuffer>; count: number}>((ok, ng) => {
		worker.onmessage = (e: MessageEvent<FromWorker>) => {
			if (e.data.type === "exported") { ok(e.data); }
			if (e.data.type === "error") { ng(new Error(e.data.message)); }
		};
		worker.onerror = (e) => ng(new Error(e.message || "変換処理を開始できませんでした"));
		worker.postMessage({type: "export", id} satisfies ToWorker);
	}).finally(() => worker.terminate());
}
function download(data: Blob, name: string): void {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(data);
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function importSaves(g: GameInfo): void {
	const input = $<HTMLInputElement>("#savefile");
	input.onchange = () => during(async () => {
		const files = [...input.files ?? []];
		input.value = "";
		if (files.length === 0) { return; }
		try {
			const saves = new Map<string, string>();
			const names: string[] = [];
			let lost = false;
			const list: {name: string; bytes: Uint8Array<ArrayBuffer>}[] = [];
			for (const f of files) {
				const bytes = new Uint8Array(await f.arrayBuffer());
				if (bytes[0] !== 0x50 || bytes[1] !== 0x4B) { list.push({name: f.name, bytes}); continue; }
				const inner = await fromZip(f, true);
				if (inner.size === 0) { throw new Error(`${f.name}: セーブデータが入っていません`); }
				for (const [name, data] of inner) { list.push({name, bytes: data}); }
			}
			for (const f of list) {
				const bytes = f.bytes;
				if (bytes[0] === 0x7B) { // {
					const data = JSON.parse(decodeText(bytes)) as {format?: string; title?: string; files?: Record<string, string>};
					if (data.format !== "webera-saves" || !data.files) { throw new Error(`${f.name}: weberaが書き出したセーブファイルではありません`); }
					for (const [k, v] of Object.entries(data.files)) { saves.set(k, String(v)); names.push(`${data.title} ${k}`); }
					continue;
				}
				const text = f.name.startsWith("text/") ? f.name : textName(f.name);
				if (text) { saves.set(text, decodeText(bytes).replace(/\r/g, "")); names.push(text.replace(/^text\//, "")); continue; }
				const c = await convertSave(f.name, bytes).catch((e: unknown) => { throw new Error(`${f.name}: ${(e as Error).message}`); });
				if (saves.has(c.file)) { throw new Error(`${c.file}が2つ選ばれています`); }
				saves.set(c.file, c.data);
				names.push(`${c.file} ${c.text}`.trim());
				lost ||= c.lost;
			}
			const old = await loadSaves(g.id);
			const over = [...saves.keys()].filter((k) => old.has(k));
			const shown = names.slice(0, 10).join("\n") + (names.length > 10 ? `\nほか${names.length - 10}件` : "");
			if (!confirm(`次のセーブデータ${saves.size}件を「${g.title}」に読み込みます。\n\n${shown}\n\n${over.length > 0 ? `既にある${over.join("、")}は上書きされ、元に戻せません。\n` : ""}よろしいですか？`)) { return; }
			for (const [k, v] of saves) { await putSave(g.id, k, v); }
			message(`セーブデータ${saves.size}件を読み込みました` + (lost ? "(MAP・XML・DataTableの保存データは取り込めません)" : ""));
			await render();
		} catch (e) { message((e as Error).message, true); }
	});
	input.click();
}

const pick = (sel: string, f: (files: FileList) => void) => {
	const input = $<HTMLInputElement>(sel);
	input.onchange = () => { if (input.files?.length) { f(input.files); } };
};
pick("#zip", (l) => { const f = l[0]; void add(() => fromZip(f), f.name.replace(/\.zip$/i, "")).then(() => { $<HTMLInputElement>("#zip").value = ""; }); });
pick("#folder", (l) => { void add(() => fromFolder(l), l[0].webkitRelativePath.split("/")[0]).then(() => { $<HTMLInputElement>("#folder").value = ""; }); });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
	e.preventDefault();
	const f = e.dataTransfer?.files[0];
	if (f && document.body.dataset.page === "library") { void add(() => fromZip(f), f.name.replace(/\.zip$/i, "")); }
});
$("#sample").onclick = () => void add(async () => {
	const r = await fetch("sample.zip");
	return fromZip(new File([await r.blob()], "sample.zip"));
}, "サンプル");

$("#retry").onclick = () => location.reload();
$("#protect").onclick = () => void protection(true);
watch(() => document.body.dataset.page === "library");
void render();
if ("serviceWorker" in navigator) {
	navigator.serviceWorker.register("sw.js").catch(() => { /* file://や非HTTPSでは使えない。オンラインでは動く */ });
}
