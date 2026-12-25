import {Game} from "./game";
import {fromFolder, fromZip, install} from "./importer";
import {deleteGame, type Files, type GameInfo, listGames, loadSaves, putSave, updateGame} from "./storage";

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

async function render(): Promise<void> {
	const games = await listGames();
	$("#games").replaceChildren(...games.map((g) => {
		const li = document.createElement("li");
		const play = button(g.title, () => void open(g), "play");
		const info = document.createElement("small");
		info.textContent = `${g.files}ファイル / ${(g.bytes / 1048576).toFixed(1)}MB` + (g.played ? ` / 最終プレイ ${new Date(g.played).toLocaleString("ja-JP")}` : "");
		const tools = document.createElement("div");
		tools.className = "tools";
		tools.append(
			button("セーブを書き出す", () => void exportSaves(g)), button("セーブを読み込む", () => importSaves(g)),
			button("削除", () => void remove(g), "danger"),
		);
		li.append(play, info, tools);
		return li;
	}));
	$("#empty").hidden = games.length > 0;
}

async function open(g: GameInfo): Promise<void> {
	await updateGame({...g, played: Date.now()});
	document.body.dataset.page = "game";
	document.title = g.title;
	new Game(g, () => {
		document.body.dataset.page = "library";
		document.title = "webera";
		void render();
	});
}

async function add(read: () => Promise<Files>, name: string): Promise<void> {
	try {
		message(`「${name}」を取り込んでいます…`);
		const files = await read();
		void navigator.storage?.persist?.();
		const info = await install(files, name);
		const same = (await listGames()).find((g) => g.title === info.title && g.id !== info.id);
		if (same && confirm(`「${info.title}」は既に登録されています。\nセーブデータを残したまま、新しい内容に更新しますか？\n(キャンセルすると別のゲームとして追加します)`)) {
			await deleteGame(info.id);
			await install(files, name, same);
			message(`「${info.title}」を更新しました`);
		} else {
			message(`「${info.title}」を追加しました`);
		}
	} catch (e) {
		message((e as Error).name === "QuotaExceededError" ? "端末の空き容量が足りません" : (e as Error).message, true);
	}
	await render();
}

async function remove(g: GameInfo): Promise<void> {
	if (!confirm(`「${g.title}」とセーブデータを、この端末から削除します。元に戻せません。よろしいですか？`)) { return; }
	await deleteGame(g.id);
	message(`「${g.title}」を削除しました`);
	await render();
}

async function exportSaves(g: GameInfo): Promise<void> {
	const saves = await loadSaves(g.id);
	if (saves.size === 0) { message("セーブデータはまだありません"); return; }
	const a = document.createElement("a");
	a.href = URL.createObjectURL(new Blob([JSON.stringify({format: "webera-saves", title: g.title, files: Object.fromEntries(saves)})], {type: "application/json"}));
	a.download = `${g.title.replace(/[\\/:*?"<>|]/g, "_")}_save.json`;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 10000);
	message(`セーブデータ${saves.size}件を書き出しました`);
}
function importSaves(g: GameInfo): void {
	const input = $<HTMLInputElement>("#savefile");
	input.onchange = async () => {
		const file = input.files?.[0];
		input.value = "";
		if (!file) { return; }
		try {
			const data = JSON.parse(await file.text()) as {format?: string; title?: string; files?: Record<string, string>};
			if (data.format !== "webera-saves" || !data.files) { throw new Error(); }
			const n = Object.keys(data.files).length;
			if (!confirm(`「${data.title}」のセーブデータ${n}件を「${g.title}」に読み込みます。\n同じ番号のセーブは上書きされます。よろしいですか？`)) { return; }
			for (const [k, v] of Object.entries(data.files)) { await putSave(g.id, k, String(v)); }
			message(`セーブデータ${n}件を読み込みました`);
		} catch { message("weberaが書き出したセーブファイルではありません", true); }
	};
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

void render();
if ("serviceWorker" in navigator) {
	navigator.serviceWorker.register("sw.js").catch(() => { /* file://や非HTTPSでは使えない。オンラインでは動く */ });
}
