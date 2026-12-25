// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { gunzipSync, gzipSync } from "node:zlib";

test("rebuilds gzip only changed disk pieces and preserve the original bytes", (t) => {
	const root = fs.mkdtempSync(join(tmpdir(), "undroid-pieces-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const out = join(root, "site");
	const src = join(root, "disk");
	const PIECE = 1 << 20;
	const script = fs.readFileSync(new URL("../../scripts/build-site.mjs", import.meta.url), "utf8");
	const writer = script.slice(script.indexOf("function pieces("), script.indexOf('pieces("system",'));
	let calls = 0;
	const pieces = runInNewContext(writer + "\npieces", {
		...fs, join, Buffer, root, process, createHash, randomUUID, PIECE, out,
		gzipSync(bytes, opts) { calls++; return gzipSync(bytes, opts); },
	});
	const input = Buffer.alloc(PIECE + 4096, 42);
	function build() {
		fs.rmSync(out, { recursive: true, force: true });
		fs.writeFileSync(src, input);
		pieces("system", src);
		const manifest = fs.readFileSync(join(out, "img/system.json"), "utf8");
		const { version } = JSON.parse(manifest);
		const parts = ["000000", "000001"].map((id) => gunzipSync(fs.readFileSync(join(out, "img/system", version, id))));
		assert.ok(Buffer.concat(parts).equals(input));
		return manifest;
	}
	const cold = build();
	assert.equal(calls, 2);
	assert.equal(build(), cold);
	assert.equal(calls, 2);
	input[PIECE]++;
	assert.notEqual(build(), cold);
	assert.equal(calls, 3);
});
