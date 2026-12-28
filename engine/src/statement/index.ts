import type {Line} from "../error";
import type {Leaf} from "../value";
import type VM from "../vm";
import type {GraphicsOp} from "./graphics";

export type Style = {
	color: string; focus: string; font: string;
	bold: boolean; italic: boolean; strike: boolean; underline: boolean;
};

export type Piece = {
	text: string;
	style: Style;
	/** 同じ番号の断片は1つのボタンとして扱う */
	button?: number;
	value?: string;
	title?: string;
	/** 行頭からの位置(文字サイズの1/100単位) */
	pos?: number;
	/** spriteは画面側の描画命令{op:"sprite"}の番号。無ければその名前の画像はない */
	img?: {src: string; sprite?: number; srcb?: string; width?: number; height?: number; ypos?: number};
	/** 塗りつぶし・空白(文字サイズの1/100単位) */
	shape?: {type: "rect" | "space"; x: number; y: number; width: number; height: number};
};

export type Output =
	| {type: "content"; align: "LEFT" | "CENTER" | "RIGHT"; children: Piece[]}
	| {type: "line"; value: string; style: Style}
	| {type: "clear"; count: number}
	| {type: "background"; color: string}
	| {type: "title"; value: string}
	| {type: "sound"; action: "bgm" | "se" | "stopbgm" | "stopse" | "bgmvolume" | "sevolume"; value: string}
	| {type: "island"; children: Piece[][] | null}
	| {type: "graphics"; op: GraphicsOp}
	| {type: "debug"; value: string};

export type Request =
	| {type: "wait"; force: boolean; anyKey: boolean; timeout?: number}
	| {
		type: "input"; mode: "int" | "str" | "any"; one: boolean; hasDefault: boolean; mouse: boolean;
		/** 新しい選択肢がなくても、以前の選択肢を有効なままにする */
		keep?: boolean;
		timeout?: number; showTime?: boolean;
	};

/** nullは時間切れ。clickedはボタン以外の場所を押した時のマウスボタン番号 */
export type Reply = {text: string; clicked?: number} | null;

export type Result =
	| {type: "begin"; keyword: string; force?: boolean}
	| {type: "goto"; label: string}
	| {type: "break"} | {type: "continue"} | {type: "quit"; restart?: boolean}
	| {type: "return"; value: Leaf[]};

export type EraGenerator<T = Result | null> = Generator<Request, T, Reply>;

export default abstract class Statement {
	public constructor(public raw: Line) {}
	/** 入力待ちを起こさない文はこちらを実装する(ジェネレーターを経由せず高速) */
	public exec?(vm: VM, label?: string): Result | null;
	public abstract run(vm: VM, label?: string): EraGenerator;
	/** 互換チェック用。実行せずに引数を解析し、含まれる式を返す */
	public parts?(vm: VM): unknown;
}
