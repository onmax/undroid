import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { assertReleaseAssets, fetchImages, siteInputs } from "../../scripts/images.mjs";

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const pin = (b) => ({ size: b.length, sha256: sha256(b) });
const quiet = () => {};

async function release(assets) {
	const server = createServer((req, res) => {
		const body = assets.get(req.url);
		if (!body) return res.writeHead(404).end();
		res.writeHead(200).end(body);
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
	const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
	return { url: `http://127.0.0.1:${port}/rel`, close: () => new Promise((r) => server.close(r)) };
}

function tempDir(t) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-images-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("fetchImages downloads each pinned file and unpacks it into the directory", async (t) => {
	const kernel = Buffer.from("kernel bytes ".repeat(1000));
	const system = Buffer.alloc(300_000, 7);
	const rel = await release(new Map([
		["/rel/kernel.wasm.zst", zstdCompressSync(kernel)],
		["/rel/system.img.zst", zstdCompressSync(system)],
	]));
	t.after(rel.close);
	const dir = tempDir(t);

	await fetchImages({ manifest: { release: rel.url, files: { "kernel.wasm": pin(kernel), "system.img": pin(system) } }, dir, log: quiet });

	assert.deepEqual(readFileSync(join(dir, "kernel.wasm")), kernel);
	assert.deepEqual(readFileSync(join(dir, "system.img")), system);
	assert.deepEqual(readdirSync(dir).sort(), ["kernel.wasm", "system.img"]);
});

test("fetchImages rejects a download that does not match its pin and keeps nothing", async (t) => {
	const pinned = Buffer.from("the published image");
	const rel = await release(new Map([["/rel/vendor.img.zst", zstdCompressSync(Buffer.from("something else"))]]));
	t.after(rel.close);
	const dir = tempDir(t);

	await assert.rejects(
		fetchImages({ manifest: { release: rel.url, files: { "vendor.img": pin(pinned) } }, dir, log: quiet }),
		/vendor\.img.*sha256/,
	);
	assert.deepEqual(readdirSync(dir), []);
});

test("fetchImages fails on a missing release asset", async (t) => {
	const rel = await release(new Map());
	t.after(rel.close);
	const dir = tempDir(t);

	await assert.rejects(
		fetchImages({ manifest: { release: rel.url, files: { "base.cpio": pin(Buffer.from("x")) } }, dir, log: quiet }),
		/base\.cpio\.zst: HTTP 404/,
	);
	assert.equal(existsSync(join(dir, "base.cpio")), false);
});

test("fetchImages keeps a local file that matches its pin without downloading", async (t) => {
	const body = Buffer.from("already here");
	const rel = await release(new Map());
	t.after(rel.close);
	const dir = tempDir(t);
	writeFileSync(join(dir, "base.cpio"), body);

	await fetchImages({ manifest: { release: rel.url, files: { "base.cpio": pin(body) } }, dir, log: quiet });

	assert.deepEqual(readFileSync(join(dir, "base.cpio")), body);
});

test("fetchImages refuses to replace a local file that differs from its pin", async (t) => {
	const published = Buffer.from("published system");
	const local = Buffer.from("a newer local build");
	const rel = await release(new Map([["/rel/system.img.zst", zstdCompressSync(published)]]));
	t.after(rel.close);
	const dir = tempDir(t);
	writeFileSync(join(dir, "system.img"), local);

	await assert.rejects(
		fetchImages({ manifest: { release: rel.url, files: { "system.img": pin(published) } }, dir, log: quiet }),
		/system\.img.*differs/,
	);
	assert.deepEqual(readFileSync(join(dir, "system.img")), local);
});

test("siteInputs names the /data template the page asks for", () => {
	const inputs = siteInputs(`const DATA = { name: "d", template: "./data-x-preboot-9.kwsparse.gz", size: 1 };`);
	assert.equal(inputs.template, "data-x-preboot-9.kwsparse.gz");
	assert.deepEqual(inputs.required, ["kernel.wasm", "base.cpio", "data-x-preboot-9.kwsparse.gz", "system.img", "vendor.img"]);
	assert.deepEqual(inputs.optional, ["webview.apk"]);
});

test("fetchImages: two concurrent fetches of one image both succeed", async (t) => {
	const file = Buffer.from("pinned image fixture");
	const compressed = zstdCompressSync(file);
	const dir = tempDir(t);
	const sources = [];
	const realFetch = globalThis.fetch;
	t.after(() => { globalThis.fetch = realFetch; });
	globalThis.fetch = async () => new Response(new ReadableStream({ start: (controller) => { sources.push(controller); } }));
	const manifest = { release: "https://unused.invalid", files: { "disk.img": pin(file) } };

	const first = fetchImages({ manifest, dir, log: quiet });
	const second = fetchImages({ manifest, dir, log: quiet });
	while (sources.length < 2) await new Promise(setImmediate);
	// Let both pipelines open their output file before either finishes.
	await new Promise((r) => setTimeout(r, 50));
	for (const source of sources) {
		source.enqueue(compressed);
		source.close();
		await new Promise((r) => setTimeout(r, 50));
	}

	await Promise.all([first, second]);
	assert.deepEqual(readFileSync(join(dir, "disk.img")), file);
	assert.deepEqual(readdirSync(dir), ["disk.img"]);
});

test("assertReleaseAssets accepts a release with every asset and names the missing ones otherwise", () => {
	const names = ["kernel.wasm", "system.img"];
	assertReleaseAssets("images-a", names, ["system.img.zst", "kernel.wasm.zst", "extra.zst"]);
	assert.throws(() => assertReleaseAssets("images-a", names, ["kernel.wasm.zst"]), /images-a lacks system\.img\.zst/);
	assert.throws(() => assertReleaseAssets("images-a", names, []), /kernel\.wasm\.zst, system\.img\.zst/);
});
