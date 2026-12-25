// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readKwsparse } from "unkernel";

test("the template writer keeps sparse blocks without passing the entire disk to gzip", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-template-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const src = join(dir, "disk");
	const out = join(dir, "out/data.gz");
	const image = Buffer.alloc(2 << 20, 42);
	image.fill(0, 4096, 3 * 4096);
	image[3 * 4096 - 1] = 1;
	writeFileSync(src, image);

	const limit = `
		import zlib from "node:zlib";
		import { syncBuiltinESMExports } from "node:module";
		const gzip = zlib.gzipSync;
		zlib.gzipSync = (bytes, options) => {
			if (bytes.length > 1048576) throw new Error("more than 1 MiB in one gzip call");
			return gzip(bytes, options);
		};
		syncBuiltinESMExports();
	`;
	const script = new URL("../../scripts/make-data-template.mjs", import.meta.url).pathname;
	const result = spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(limit), script, src, out], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	const disk = await readKwsparse(readFileSync(out));
	assert.equal(disk.size, image.length);
	assert.equal(disk.indices.length, 511);
	assert.ok(!disk.indices.includes(1));
	for (const [i, block] of disk.indices.entries())
		assert.ok(image.subarray(block * 4096, (block + 1) * 4096).equals(disk.block(i)));
});
