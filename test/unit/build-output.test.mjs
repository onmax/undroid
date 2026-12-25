// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const build = new URL("../../scripts/build-site.mjs", import.meta.url).pathname;

for (const overlap of [false, true]) {
	test(overlap ? "a build cannot replace its own inputs" : "incomplete TV inputs leave the last build intact", (t) => {
		const dir = mkdtempSync(join(tmpdir(), "undroid-build-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const run = join(dir, "run");
		const out = overlap ? run : join(dir, "site");
		mkdirSync(run);
		mkdirSync(out, { recursive: true });
		writeFileSync(join(run, "tv-system.img"), "fixture");
		writeFileSync(join(out, "index.html"), "last build");
		const result = spawnSync(process.execPath, ["--import=data:text/javascript,globalThis.fetch=undefined", build, out, run], { encoding: "utf8" });
		assert.equal(result.status, 1, result.stderr);
		assert.equal(readFileSync(join(run, "tv-system.img"), "utf8"), "fixture");
		assert.equal(readFileSync(join(out, "index.html"), "utf8"), "last build");
		assert.match(result.stderr, overlap ? /overlap/ : /TV needs/);
	});
}
