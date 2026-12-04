import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DATA_TEMPLATE, DISTRO_FILE, IMAGES, RUN_FILES, SCRIPTS } from "../../web/files.js";

const root = resolve(import.meta.dirname, "../..");
const android = readFileSync(join(root, "web/android.js"), "utf8");

test("every guest script the page copies is in docker/", () => {
	assert.ok(SCRIPTS.length > 0);
	for (const f of SCRIPTS) assert.ok(existsSync(join(root, "docker", f)), f);
});

test("the names are plain file names the scripts can join to a directory", () => {
	for (const f of [...RUN_FILES, DISTRO_FILE, ...SCRIPTS]) assert.match(f, /^[\w.-]+$/, f);
	assert.deepEqual(RUN_FILES, [...IMAGES, DATA_TEMPLATE]);
});

test("the page takes the file names from files.js and spells none of them again", () => {
	assert.match(android, /from "\.\/files\.js"/);
	for (const f of [DATA_TEMPLATE, DISTRO_FILE]) assert.ok(!android.includes(`"${f}"`) && !android.includes(`/${f}"`), f);
});

test("no script reads web/android.js as text", () => {
	for (const f of readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".mjs")))
		assert.doesNotMatch(readFileSync(join(root, "scripts", f), "utf8"), /readFileSync\([^)]*android\.js/, f);
});

test("index.html does not copy the screen presets: the page writes the option titles from SCREEN_PRESETS", () => {
	const html = readFileSync(join(root, "web/index.html"), "utf8");
	for (const tag of html.match(/<button[^>]*data-screen=[^>]*>/g)) assert.doesNotMatch(tag, /title=/, tag);
});

test("the page has no dead counters, unused box argument or innerHTML", () => {
	assert.doesNotMatch(android, /st\.(gl|fb)\b|innerHTML|wireApkInstall\(exec, box/);
	assert.equal(android.match(/gpuCommits: 0/g).length, 1);
});

test("the page keeps no `e?.message || e`, and no ?. on what the SDK always gives", () => {
	assert.doesNotMatch(android, /\?\.message \|\|/);
	assert.doesNotMatch(android, /\bs\?\.(jit|block)|\.ready\?\.then/);
});
