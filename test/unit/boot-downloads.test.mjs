// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const page = readFileSync(new URL("../../web/android.js", import.meta.url), "utf8");
const fetchBytes = /^async function fetchBytes\b[^]*?^\}/m.exec(page)[0];
const storage = page.slice(page.indexOf("\n\t/**", page.indexOf("const installApks = wireApkInstall")), page.indexOf('bootClock.mark("storage")'));

function prepare(fetch, dataDisk) {
	return runInNewContext(fetchBytes + "\n(async () => {" + storage + "\nreturn disks; })()", {
		fetch, dataDisk, img: { hosted: true }, backend: "opfs", abs: (path) => path,
	});
}

test("the kernel request starts before the storage template finishes", async () => {
	const disk = Promise.withResolvers();
	const urls = [];
	const ready = prepare(async (url) => {
		urls.push(url);
		return new Response("kernel");
	}, () => disk.promise);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(urls, ["/kernel.wasm"]);
	const data = { kind: "data" };
	disk.resolve(data);
	assert.equal((await ready)[2], data);
});

test("a missing kernel is identified separately from the storage template", async () => {
	await assert.rejects(prepare(async () => new Response(null, { status: 404 }), async () => ({})), /kernel\.wasm: HTTP 404/);
});

test("the page preloads the SDK and its core module", () => {
	const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
	for (const file of ["web.mjs", "_chunks/core.mjs"]) assert.ok(html.includes(`<link rel="modulepreload" href="/sdk/${file}">`));
});
