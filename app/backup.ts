// 一覧画面に出す、書き出しの催促とデータの保護状態の文言。
import type {GameInfo} from "./storage";

export type Notice = {text: string; warn: boolean};
const DAY = 86400000;
const REMIND_DAYS = 3;
const LOW = 300 * 1048576;

/** 書き出しの状況。セーブがなければ何も出さない */
export function exportNotice(g: Pick<GameInfo, "played" | "exported">, hasSaves: boolean, now: number): Notice | null {
	if (!hasSaves) { return null; }
	if (!g.exported) { return {text: "セーブをまだ一度もエクスポートしていません。控えがないと、消えた時に戻せません", warn: true}; }
	const days = Math.floor((now - g.exported) / DAY);
	if (g.played > g.exported && days >= REMIND_DAYS) { return {text: `前回のエクスポートから${days}日たっています。その後に遊んだ分の控えがありません`, warn: true}; }
	return {text: `前回のエクスポート ${new Date(g.exported).toLocaleString("ja-JP")}`, warn: false};
}

const size = (n: number) => n >= 1073741824 ? `${(n / 1073741824).toFixed(1)}GB` : `${Math.round(n / 1048576)}MB`;
/** protectedがundefinedなら、ブラウザが保護の有無を教えてくれない */
export function storageNotice(isProtected: boolean | undefined, usage?: number, quota?: number): Notice {
	const state = isProtected ? "データの保護: あり(空き容量が減っても、自動では消されません)" :
		isProtected === false ? "データの保護: なし(空き容量が減ると、ブラウザがゲームとセーブを消すことがあります)" :
			"データの保護: このブラウザでは確かめられません";
	if (usage === undefined || quota === undefined) { return {text: state, warn: !isProtected}; }
	const left = Math.max(0, quota - usage);
	const low = left < LOW;
	return {text: `${state}\n使用量 ${size(usage)} / 保存できる残りの目安 ${size(left)}${low ? "。残りが少なくなっています" : ""}`, warn: !isProtected || low};
}
