// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const pageBin = () => {
	const block = /const pageBin = \[([^\]]*)\]/.exec(read("scripts/build-site.mjs"));
	assert.ok(block, "pageBin not found");
	return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};

const relativeImports = (source) =>
	[...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)].map((m) => m[1]);

test("the build copies the camera folder", () => {
	assert.ok(pageBin().includes("camera"));
});

test("every folder web/android.js imports from is copied by the build", () => {
	const copied = new Set([...pageBin(), "sdk", "wland"]);
	const imports = relativeImports(read("web/android.js"));
	assert.ok(imports.length > 0);
	const missing = imports.filter((spec) => !copied.has(posix.normalize(spec).split("/")[0]));
	assert.deepEqual(missing, []);
});

test("camera modules import only their own folder and the SDK", () => {
	const files = readdirSync(new URL("web/camera/", root)).filter((f) => f.endsWith(".js"));
	assert.ok(files.length > 0);
	const stray = [];
	for (const file of files) {
		for (const spec of relativeImports(read(`web/camera/${file}`))) {
			const target = posix.join("camera", spec);
			if (!target.startsWith("camera/") && !target.startsWith("sdk/")) stray.push(`${file}: ${spec}`);
		}
	}
	assert.deepEqual(stray, []);
});

test("an image cut into other piece sizes gets another version", () => {
	const source = read("scripts/build-site.mjs");
	const PIECE = 2 ** Number(/const PIECE = 1 << (\d+);/.exec(source)?.[1]);
	const pieces = /function pieces\(name, src\) \{[\s\S]*?\n\}/.exec(source)?.[0];
	const dir = fs.mkdtempSync(join(tmpdir(), "undroid-pieces-"));
	try {
		const src = join(dir, "system.img");
		fs.writeFileSync(src, Buffer.alloc(3 * 2 ** 20 + 5, "undroid"));
		const scope = { ...fs, createHash, gzipSync, join, console: { log() {} } };
		const build = (piece) => {
			const out = join(dir, String(piece));
			new Function(...Object.keys(scope), "out", "PIECE", `${pieces}\npieces("system", ${JSON.stringify(src)});`)(...Object.values(scope), out, piece);
			return JSON.parse(fs.readFileSync(join(out, "img/system.json"), "utf8"));
		};
		const now = build(PIECE);
		assert.notEqual(build(PIECE * 2).version, now.version);
		const out = join(dir, "rebuilt");
		execFileSync(process.execPath, [fileURLToPath(new URL("scripts/rebuild-system-pieces.mjs", root)), out, src]);
		assert.deepEqual(JSON.parse(fs.readFileSync(join(out, "img/system.json"), "utf8")), now);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
