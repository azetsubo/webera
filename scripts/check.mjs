import {spawnSync} from "node:child_process";
import {build} from "esbuild";
await build({entryPoints: ["scripts/check.ts"], outfile: "dist/check.mjs", bundle: true, platform: "node", format: "esm", logLevel: "warning"});
process.exit(spawnSync(process.execPath, ["dist/check.mjs", ...process.argv.slice(2)], {stdio: "inherit"}).status ?? 1);
