import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, ftruncateSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { encodeKwsparse, readKwsparse } from "unkernel";
import { makeDataTemplate } from "../../scripts/make-data-template.mjs";
import { PIECE, writePieces } from "../../scripts/pieces.mjs";

function tempDir(t) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-pieces-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

// Reads an image back the way web/sw.js does
function reassemble(img, name) {
	const m = JSON.parse(readFileSync(join(img, `${name}.json`), "utf8"));
	const zero = new Set(m.zero), plain = new Set(m.plain);
	const parts = [];
	for (let i = 0; i * m.piece < m.size; i++) {
		if (zero.has(i)) { parts.push(Buffer.alloc(Math.min(m.piece, m.size - i * m.piece))); continue; }
		const body = readFileSync(join(img, name, m.version, String(i).padStart(6, "0")));
		parts.push(plain.has(i) ? body : gunzipSync(body));
	}
	return Buffer.concat(parts);
}

test("writePieces skips all-zero pieces, keeps incompressible ones raw, and reassembles to the image", (t) => {
	const dir = tempDir(t);
	// pieces: text, zeros, random, zeros, a short text tail
	const image = Buffer.concat([
		Buffer.from("ext4 ".repeat(PIECE / 5 + 1)).subarray(0, PIECE),
		Buffer.alloc(PIECE),
		randomBytes(PIECE),
		Buffer.alloc(PIECE),
		Buffer.from("tail ".repeat(1000)),
	]);
	const src = join(dir, "disk.img");
	writeFileSync(src, image);
	const img = join(dir, "img");

	const { manifest } = writePieces(src, img, "disk", join(dir, "cache"));

	assert.deepEqual(manifest, {
		size: image.length,
		piece: PIECE,
		version: createHash("sha256").update(image).digest("hex").slice(0, 16),
		zero: [1, 3],
		encoding: "gzip",
		plain: [2],
	});
	assert.deepEqual(JSON.parse(readFileSync(join(img, "disk.json"), "utf8")), manifest);
	assert.equal(existsSync(join(img, "disk", manifest.version, "000001")), false);
	assert.ok(reassemble(img, "disk").equals(image));
});

test("writePieces stores an all-zero tail piece as zero, at its short length", (t) => {
	const dir = tempDir(t);
	const image = Buffer.concat([Buffer.from("x".repeat(PIECE)), Buffer.alloc(4096)]);
	const src = join(dir, "disk.img");
	writeFileSync(src, image);
	const img = join(dir, "img");

	const { manifest } = writePieces(src, img, "disk", join(dir, "cache"));

	assert.deepEqual(manifest.zero, [1]);
	assert.ok(reassemble(img, "disk").equals(image));
});

test("writePieces reuses a cache entry only when its settings match", (t) => {
	const dir = tempDir(t);
	const image = Buffer.concat([Buffer.from("y".repeat(PIECE)), randomBytes(PIECE)]);
	const src = join(dir, "disk.img");
	writeFileSync(src, image);
	const cache = join(dir, "cache");

	const cold = writePieces(src, join(dir, "a"), "disk", cache);
	const warm = writePieces(src, join(dir, "b"), "disk", cache);
	assert.equal(cold.cached, false);
	assert.equal(warm.cached, true);
	assert.deepEqual(warm.manifest, cold.manifest);
	assert.ok(reassemble(join(dir, "b"), "disk").equals(image));

	const index = join(cache, cold.sha256, "pieces.json");
	writeFileSync(index, JSON.stringify({ ...JSON.parse(readFileSync(index, "utf8")), format: "piece 4096" }));
	assert.equal(writePieces(src, join(dir, "c"), "disk", cache).cached, false);
	assert.ok(reassemble(join(dir, "c"), "disk").equals(image));
});

test("makeDataTemplate keeps the non-zero blocks, as one gzipped kwsparse image", async (t) => {
	const dir = tempDir(t);
	const src = join(dir, "data.img");
	const size = 64 << 20;
	/** @type {[number, Uint8Array][]} */
	const blocks = [0, 1, 2, 300, 4095, 9000, 16383].map((b) => [b, new Uint8Array(4096).fill((b % 250) + 1)]);
	blocks[3][1].fill(0, 0, 4095); // only the last byte is set
	const fd = openSync(src, "w");
	ftruncateSync(fd, size);
	for (const [b, data] of blocks) writeSync(fd, data, 0, 4096, b * 4096);
	closeSync(fd);
	const out = join(dir, "t/data.kwsparse.gz");

	const made = await makeDataTemplate(src, out);

	const gz = readFileSync(out);
	assert.deepEqual(made, { size, blocks: blocks.length, raw: 24 + 8 * blocks.length + 4096 * blocks.length, gz: gz.length });
	const back = await readKwsparse(gz);
	assert.equal(back.size, size);
	assert.deepEqual(back.indices, blocks.map(([b]) => b));
	blocks.forEach(([, data], i) => assert.deepEqual(back.block(i), data));
	// the bytes the in-memory version wrote
	assert.ok(gz.equals(gzipSync(encodeKwsparse({ size, blockSize: 4096, blocks }), { level: 9 })));
});

test("make-data-template streams: memory stays under the image's data size", (t) => {
	const dir = tempDir(t);
	const src = join(dir, "data.img");
	const mib = Buffer.alloc(1 << 20, 0x5a);
	const fd = openSync(src, "w");
	ftruncateSync(fd, 256 << 20);
	for (let m = 0; m < 128; m++) writeSync(fd, mib, 0, mib.length, 2 * m * mib.length);
	closeSync(fd);
	const rss = "data:text/javascript,process.on('exit',()=>console.log('maxrss',process.resourceUsage().maxRSS))";
	const script = resolve(import.meta.dirname, "../../scripts/make-data-template.mjs");
	const r = spawnSync(process.execPath, ["--import", rss, script, src, join(dir, "data.kwsparse.gz")], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	const kib = Number(/maxrss (\d+)/.exec(r.stdout)[1]);
	// Node with unkernel loaded takes about 60 MiB; holding the 128 MiB of blocks would take several times that
	assert.ok(kib < 160 * 1024, `peak RSS ${(kib / 1024).toFixed(0)} MiB`);
});
