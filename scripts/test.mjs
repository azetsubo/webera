// テストをesbuildでまとめてからNodeのテストランナーで実行する
import {spawnSync} from "node:child_process";
import {readdirSync} from "node:fs";
import {build} from "esbuild";

const entryPoints = readdirSync("test").filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`);
await build({entryPoints, outdir: "dist/test", outExtension: {".js": ".mjs"}, bundle: true, platform: "node", format: "esm", sourcemap: "inline", logLevel: "warning"});
const r = spawnSync(process.execPath, ["--enable-source-maps", "--test", ...entryPoints.map((f) => f.replace("test/", "dist/test/").replace(".ts", ".mjs"))], {stdio: "inherit"});
process.exit(r.status ?? 1);
