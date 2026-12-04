import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { siteInputs } from "../../scripts/images.mjs";

const root = resolve(import.meta.dirname, "../..");
const js = readFileSync(join(root, "web/android.js"), "utf8");
const distro = /const DISTRO = "\/distros\/([^"]+)"/.exec(js)[1];

// A few MiB of stand-in images: the build only cuts them into pieces
function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-build-site-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const web = join(dir, "run"), distros = join(dir, "distros");
	mkdirSync(web);
	mkdirSync(distros);
	// MIB - 1 MiB of text, then an all-zero piece
	const image = (mib, fill) => Buffer.concat([Buffer.from(fill.repeat((mib - 1) << 19)), Buffer.alloc(1 << 20)]);
	for (const name of siteInputs(js).required) writeFileSync(join(web, name), `${name} bytes`);
	writeFileSync(join(web, "system.img"), image(3, "sy"));
	writeFileSync(join(web, "vendor.img"), image(2, "ve"));
	writeFileSync(join(distros, distro), image(2, "al"));
	return { dir, web, distros, cache: join(dir, "cache") };
}

const build = (out, { web, distros, cache }) =>
	spawnSync(process.execPath, [join(root, "scripts/build-site.mjs"), out, web, distros], {
		encoding: "utf8",
		env: { ...process.env, PIECE_CACHE: cache },
	});

const listing = (dir) => readdirSync(dir, { recursive: true }).sort();
// Each file's path and SHA-256, like `find -type f | xargs sha256sum`
const sums = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
	.filter((e) => e.isFile())
	.map((e) => {
		const p = join(e.parentPath, e.name);
		return `${createHash("sha256").update(readFileSync(p)).digest("hex")} ${p.slice(dir.length)}`;
	})
	.sort();

test("build-site builds into OUT and leaves no temporary directory beside it", (t) => {
	const f = fixture(t);
	const out = join(f.dir, "site");
	const r = build(out, f);
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(out, "index.html")));
	const system = JSON.parse(readFileSync(join(out, "img/system.json"), "utf8"));
	assert.equal(system.size, 3 << 20);
	assert.deepEqual(system.zero, [2]);
	assert.deepEqual(readdirSync(f.dir).sort(), ["cache", "distros", "run", "site"]);
});

test("build-site refuses an OUT that is, contains or is inside an input directory", (t) => {
	const f = fixture(t);
	const before = listing(f.dir);
	for (const out of [f.web, f.dir, join(f.web, "site"), join(f.distros, "site"), join(f.cache, "site")]) {
		const r = build(out, f);
		assert.notEqual(r.status, 0, out);
		assert.match(r.stderr, /overlaps the (input directory|piece cache)/);
		assert.deepEqual(listing(f.dir), before, out);
	}
});

test("build-site keeps the last good build when an input is missing", (t) => {
	const f = fixture(t);
	const out = join(f.dir, "site");
	assert.equal(build(out, f).status, 0);
	const good = listing(out);
	rmSync(join(f.web, "vendor.img"));
	const r = build(out, f);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /missing inputs: .*vendor\.img/);
	assert.deepEqual(listing(out), good);
});

test("build-site reuses cached pieces, byte for byte, and drops entries of other images", (t) => {
	const f = fixture(t);
	const cold = build(join(f.dir, "cold"), f);
	assert.equal(cold.status, 0, cold.stderr);
	assert.doesNotMatch(cold.stdout, /from cache/);
	mkdirSync(join(f.cache, "0".repeat(64)));
	const warm = build(join(f.dir, "warm"), f);
	assert.equal(warm.status, 0, warm.stderr);
	assert.match(warm.stdout, /img\/system: .*from cache/);
	assert.deepEqual(sums(join(f.dir, "warm")), sums(join(f.dir, "cold")));
	assert.equal(readdirSync(f.cache).length, 3);
});

test("build-site refuses a piece cache inside an input directory", (t) => {
	const f = fixture(t);
	const before = listing(f.dir);
	const r = build(join(f.dir, "site"), { ...f, cache: f.web });
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /overlaps the input directory/);
	assert.deepEqual(listing(f.dir), before);
});
