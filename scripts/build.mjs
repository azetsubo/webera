// dist/web に、静的ファイルとして配信できる一式を作る
import {createHash} from "node:crypto";
import {cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from "node:fs";
import {join, relative} from "node:path";
import {build} from "esbuild";
import {zipSync} from "fflate";
import {icon} from "./icon.mjs";

const OUT = "dist/web";
rmSync(OUT, {recursive: true, force: true});
mkdirSync(OUT, {recursive: true});
cpSync("public", OUT, {recursive: true});

const common = {bundle: true, format: "esm", target: "es2022", minify: true, legalComments: "none", logLevel: "warning"};
await build({...common, entryPoints: {main: "app/main.ts", worker: "app/worker.ts", unzip: "app/unzip.ts"}, outdir: OUT});
for (const s of [192, 512]) { writeFileSync(join(OUT, `icon-${s}.png`), icon(s)); }
writeFileSync(join(OUT, "licenses.txt"), "\uFEFF" + [
	"webera は eraJS (MIT) を改変し、Emuera / Emuera.EM の仕様とソースコードを参考に作り直したものです。\nEmuera本体ではなく、Emueraの作者とは無関係です。",
	...["eraJS.md", "Emuera.txt", "fflate.txt"].map((f) => `==== ${f.replace(/\..*/, "")} ====\n` + readFileSync(`licenses/${f}`, "utf8").replace(/^\uFEFF/, "")),
].join("\n\n"));

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const sample = {};
for (const p of walk("sample")) { sample["sample/" + relative("sample", p).replace(/\\/g, "/")] = [readFileSync(p), {mtime: "2024-01-01T00:00:00"}]; }
writeFileSync(join(OUT, "sample.zip"), zipSync(sample));

const files = walk(OUT).sort();
const hash = createHash("sha256");
for (const f of files) { hash.update(f).update(readFileSync(f)); }
await build({
	...common, format: "iife", entryPoints: ["app/sw.ts"], outfile: join(OUT, "sw.js"),
	define: {VERSION: JSON.stringify(hash.digest("hex").slice(0, 12)), ASSETS: JSON.stringify(["./", ...files.map((f) => relative(OUT, f).replace(/\\/g, "/"))])},
});
console.log(`${OUT} を作成しました (${files.length + 1}ファイル)`);
if (process.argv.includes("--serve")) { await import("./serve.mjs"); }
