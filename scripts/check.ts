// 使い方: npm run check -- "ゲームのフォルダ"
import {readdirSync, readFileSync, statSync} from "node:fs";
import {join, relative} from "node:path";
import {locate} from "../app/importer";
import {decodeText} from "../app/text";
import {check, compile} from "../engine/src/index";

const root = process.argv[2];
if (!root) { console.error('使い方: npm run check -- "ゲームのフォルダ"'); process.exit(1); }
const files = new Map<string, Uint8Array<ArrayBuffer>>();
const walk = (d: string) => {
	for (const f of readdirSync(d)) {
		const p = join(d, f);
		if (statSync(p).isDirectory()) { walk(p); }
		else if (/\.(erb|erh|erd|csv|als|config)$/i.test(f)) { files.set(relative(root, p).replace(/\\/g, "/"), new Uint8Array(readFileSync(p))); }
	}
};
walk(root);
const start = Date.now();
const {vm, warnings} = compile(new Map([...locate(files)].map(([k, v]) => [k, decodeText(v)])));
const loaded = Date.now();
const all = check(vm);
console.log(`関数 ${vm.code.fnList.length}個 / 読み込み ${loaded - start}ms / 全体の解析 ${Date.now() - loaded}ms`);
if (warnings.length > 0) { console.log(`\n■ 読み込み時の警告 ${warnings.length}件\n${warnings.slice(0, 50).join("\n")}`); }
for (const [level, title] of [["error", "動かない見込みの行"], ["limited", "無視される機能"]] as const) {
	const list = all.filter((p) => p.level === level);
	console.log(`\n■ ${title} ${list.length}件`);
	const kinds = new Map<string, typeof list>();
	for (const p of list) { kinds.set(p.message, [...kinds.get(p.message) ?? [], p]); }
	for (const [m, l] of [...kinds].sort((a, b) => b[1].length - a[1].length).slice(0, 100)) {
		console.log(`${String(l.length).padStart(5)}件  ${m}\n         例: ${l[0].line.file}:${l[0].line.line + 1}  ${l[0].line.text.slice(0, 80)}`);
	}
}
