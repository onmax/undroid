import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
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
