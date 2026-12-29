import assert from "node:assert/strict";
import {test} from "node:test";
import {exportNotice, storageNotice} from "../app/backup";

const DAY = 86400000;
test("書き出しの催促は、控えのないセーブがある時だけ目立たせる", () => {
	const now = 100 * DAY;
	assert.equal(exportNotice({played: now}, false, now), null);
	assert.equal(exportNotice({played: now}, true, now)?.warn, true);
	// 書き出した後に遊んでいなければ、何日たっても促さない
	assert.equal(exportNotice({played: 10 * DAY, exported: 11 * DAY}, true, now)?.warn, false);
	assert.equal(exportNotice({played: now, exported: now - 3 * DAY + 1}, true, now)?.warn, false);
	const old = exportNotice({played: now, exported: now - 3 * DAY}, true, now)!;
	assert.equal(old.warn, true);
	assert.match(old.text, /3日/);
});
test("保護されていない時と、残りが少ない時に警告する", () => {
	const GB = 1073741824;
	assert.equal(storageNotice(true, GB, 10 * GB).warn, false);
	assert.match(storageNotice(true, GB, 10 * GB).text, /使用量 1\.0GB .*9\.0GB/);
	assert.equal(storageNotice(false, GB, 10 * GB).warn, true);
	assert.equal(storageNotice(undefined).warn, true);
	assert.match(storageNotice(true, GB, GB + 1048576).text, /残りが少なく/);
	assert.match(storageNotice(true, 2 * GB, GB).text, /目安 0MB/);
});
