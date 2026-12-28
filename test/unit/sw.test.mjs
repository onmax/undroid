import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import vm from "node:vm";

const ORIGIN = "https://undroid.test";
const source = readFileSync(new URL("../../web/sw.js", import.meta.url), "utf8");
const settle = () => new Promise((r) => setTimeout(r, 20));

function image(size, zeroPieces, piece) {
	const bytes = new Uint8Array(size);
	for (let i = 0; i < size; i++) bytes[i] = zeroPieces.includes(Math.floor(i / piece)) ? 0 : (i * 7 + 3) % 251;
	return bytes;
}

function site({ name = "disk", piece = 1024, size = 3 * 1024 + 300, zero = [1], plain = [2], version = "v1" } = {}) {
	const bytes = image(size, zero, piece);
	const files = /** @type {Map<string, string | Uint8Array>} */ (new Map([[`/img/${name}.json`, JSON.stringify({ size, piece, version, zero, encoding: "gzip", plain })]]));
	for (let i = 0; i * piece < size; i++) {
		if (zero.includes(i)) continue;
		const p = bytes.subarray(i * piece, Math.min(size, (i + 1) * piece));
		files.set(`/img/${name}/${version}/${String(i).padStart(6, "0")}`, plain.includes(i) ? p : gzipSync(p));
	}
	return { bytes, files };
}

function cacheStorage({ put = async (m, k, res) => { m.set(k, res); } } = {}) {
	const stores = new Map();
	const key = (r) => new URL(typeof r === "string" ? r : r.url, ORIGIN).href;
	const open = async (name) => {
		if (!stores.has(name)) stores.set(name, new Map());
		const m = stores.get(name);
		return {
			match: async (r) => m.get(key(r))?.clone(),
			put: async (r, res) => put(m, key(r), res),
			keys: async () => [...m.keys()].map((u) => new Request(u)),
			delete: async (r) => m.delete(key(r)),
		};
	};
	return { open, keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n), stores };
}

function load(files, { put = undefined, failures = new Map() } = {}) {
	const handlers = {};
	const fetched = [];
	const waited = [];
	const pauses = [];
	const caches = cacheStorage({ put });
	const fetch = async (url) => {
		const path = new URL(url, ORIGIN).pathname;
		fetched.push(path);
		const failure = failures.get(path)?.shift();
		if (failure === "drop") throw new TypeError("Failed to fetch");
		if (failure !== undefined) return new Response("busy", { status: failure });
		const body = files.get(path);
		return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
	};
	const setTimeout = (fn, ms) => {
		pauses.push(ms);
		return setImmediate(fn);
	};
	const self = {
		addEventListener: (type, fn) => { handlers[type] = fn; },
		skipWaiting: () => {},
		clients: { claim: async () => {} },
	};
	vm.runInContext(source, vm.createContext({
		self, caches, fetch, setTimeout, location: new URL(`${ORIGIN}/sw.js`), URL, Request, Response, Blob, DecompressionStream, console,
	}));
	const get = async (path, { range = "", method = "GET" } = {}) => {
		let answer = null;
		handlers.fetch({
			request: new Request(`${ORIGIN}${path}`, { method, headers: range ? { range } : {} }),
			respondWith: (p) => { answer = p; },
			waitUntil: (p) => { waited.push(p); },
		});
		return answer && (await answer);
	};
	return { handlers, fetched, waited, pauses, caches, get };
}

const body = async (res) => new Uint8Array(await res.arrayBuffer());

test("serves a Range across gzip, all-zero and plain pieces", async () => {
	const { bytes, files } = site();
	const sw = load(files);
	const res = await sw.get("/img/disk.img", { range: "bytes=500-3100" });
	assert.equal(res.status, 206);
	assert.equal(res.headers.get("content-range"), "bytes 500-3100/3372");
	assert.equal(res.headers.get("content-length"), "2601");
	assert.deepEqual(await body(res), bytes.slice(500, 3101));
	assert.ok(!sw.fetched.includes("/img/disk/v1/000001"), "an all-zero piece is never fetched");
});

test("clamps the end of a Range to the image", async () => {
	const { bytes, files } = site();
	const res = await load(files).get("/img/disk.img", { range: "bytes=3000-999999" });
	assert.equal(res.headers.get("content-range"), "bytes 3000-3371/3372");
	assert.deepEqual(await body(res), bytes.slice(3000));
});

test("answers a small image without Range whole, as 200", async () => {
	const { bytes, files } = site();
	const res = await load(files).get("/img/disk.img");
	assert.equal(res.status, 200);
	assert.equal(res.headers.get("content-range"), null);
	assert.deepEqual(await body(res), bytes);
});

test("bounds an open-ended Range to 16 pieces", async () => {
	const zero = Array.from({ length: 39 }, (_, i) => i + 1);
	const { bytes, files } = site({ piece: 64, size: 64 * 40, zero, plain: [] });
	const res = await load(files).get("/img/disk.img", { range: "bytes=0-" });
	assert.equal(res.headers.get("content-range"), "bytes 0-1023/2560");
	assert.deepEqual(await body(res), bytes.slice(0, 1024));
});

test("answers 416 for a Range past the end", async () => {
	const { files } = site();
	const res = await load(files).get("/img/disk.img", { range: "bytes=5000-6000" });
	assert.equal(res.status, 416);
	assert.equal(res.headers.get("content-range"), "bytes */3372");
});

test("keeps pieces: a repeat read downloads nothing", async () => {
	const { bytes, files } = site();
	const sw = load(files);
	await body(await sw.get("/img/disk.img", { range: "bytes=0-99" }));
	await settle();
	const before = sw.fetched.length;
	const res = await sw.get("/img/disk.img", { range: "bytes=0-3371" });
	assert.deepEqual(await body(res), bytes);
	assert.equal(sw.fetched.length, before);
});

test("refuses a piece that arrives short and does not keep it", async () => {
	for (const { i, plain } of [{ i: 0, plain: [] }, { i: 2, plain: [2] }, { i: 3, plain: [] }]) {
		const { files } = site({ plain });
		const path = `/img/disk/v1/${String(i).padStart(6, "0")}`;
		const whole = /** @type {Uint8Array} */ (files.get(path));
		files.set(path, plain.length ? whole.subarray(0, 100) : gzipSync(gunzipSync(whole).subarray(0, 100)));
		const sw = load(files);
		const res = await sw.get("/img/disk.img", { range: `bytes=${i * 1024}-${i * 1024 + 199}` });
		assert.equal(res.status, 502, `piece ${i}`);
		assert.match(await res.text(), /000\d+: 100 bytes, not (1024|300)/);
		await settle();
		const urls = (await (await sw.caches.open("img-pieces-v2")).keys()).map((r) => r.url);
		assert.ok(!urls.includes(`${ORIGIN}${path}`), `piece ${i} is not cached`);
	}
});

test("fetches a piece again, after a pause, when the connection drops or the server fails", async () => {
	for (const failure of ["drop", 500, 503, 408, 429]) {
		const { bytes, files } = site();
		const sw = load(files, { failures: new Map([["/img/disk/v1/000000", [failure, failure]]]) });
		const res = await sw.get("/img/disk.img", { range: "bytes=0-99" });
		assert.equal(res.status, 206, `after ${failure}`);
		assert.deepEqual(await body(res), bytes.slice(0, 100));
		assert.equal(sw.fetched.filter((p) => p === "/img/disk/v1/000000").length, 3, `after ${failure}`);
		assert.equal(sw.pauses.length, 2);
		assert.ok(sw.pauses[1] > sw.pauses[0] && sw.pauses[0] > 0, "each pause is longer");
	}
});

test("gives up on a piece after 3 more tries", async () => {
	const { files } = site();
	const sw = load(files, { failures: new Map([["/img/disk/v1/000000", Array(10).fill(503)]]) });
	const res = await sw.get("/img/disk.img", { range: "bytes=0-99" });
	assert.equal(res.status, 502);
	assert.match(await res.text(), /000000: HTTP 503/);
	assert.equal(sw.fetched.filter((p) => p === "/img/disk/v1/000000").length, 4);
});

test("does not fetch a missing piece again", async () => {
	const { files } = site();
	files.delete("/img/disk/v1/000000");
	const sw = load(files);
	const res = await sw.get("/img/disk.img", { range: "bytes=0-99" });
	assert.equal(res.status, 502);
	assert.match(await res.text(), /000000: HTTP 404/);
	assert.equal(sw.fetched.filter((p) => p === "/img/disk/v1/000000").length, 1);
	assert.deepEqual(sw.pauses, []);
});

test("fetches the manifest again when the connection drops", async () => {
	const { bytes, files } = site();
	const sw = load(files, { failures: new Map([["/img/disk.json", ["drop"]]]) });
	const res = await sw.get("/img/disk.img", { range: "bytes=0-99" });
	assert.equal(res.status, 206);
	assert.deepEqual(await body(res), bytes.slice(0, 100));
	assert.equal(sw.fetched.filter((p) => p === "/img/disk.json").length, 2);
});

test("answers a miss before the piece is in the cache", async () => {
	const { bytes, files } = site();
	const sw = load(files, { put: () => new Promise(() => {}) });
	const late = new Promise((r) => setTimeout(r, 1000, "still waiting for cache.put"));
	const res = await Promise.race([sw.get("/img/disk.img", { range: "bytes=0-99" }), late]);
	assert.notEqual(res, "still waiting for cache.put");
	assert.deepEqual(await body(res), bytes.slice(0, 100));
	assert.ok(sw.waited.length > 0, "the puts are left to event.waitUntil");
});

test("drops cached pieces of the image's other versions only", async () => {
	const { files } = site();
	const sw = load(files);
	const cache = await sw.caches.open("img-pieces-v2");
	await cache.put(`${ORIGIN}/img/disk/v0/000000`, new Response("old"));
	await cache.put(`${ORIGIN}/img/other/v0/000000`, new Response("other image"));
	await body(await sw.get("/img/disk.img", { range: "bytes=0-9" }));
	await settle();
	const urls = (await cache.keys()).map((r) => r.url);
	assert.ok(!urls.includes(`${ORIGIN}/img/disk/v0/000000`));
	assert.ok(urls.includes(`${ORIGIN}/img/other/v0/000000`));
	assert.ok(urls.includes(`${ORIGIN}/img/disk/v1/000000`));
});

test("leaves other requests to the network", async () => {
	const { files } = site();
	const sw = load(files);
	assert.equal(await sw.get("/index.html"), null);
	assert.equal(await sw.get("/img/disk.img", { method: "POST" }), null);
});

test("answers 502 when the manifest is missing", async () => {
	const res = await load(new Map()).get("/img/disk.img", { range: "bytes=0-9" });
	assert.equal(res.status, 502);
	assert.match(await res.text(), /disk\.json: HTTP 404/);
});

test("on activate, deletes old piece caches and keeps others", async () => {
	const sw = load(new Map());
	for (const name of ["img-pieces-v1", "img-pieces-v2", "unrelated"]) await sw.caches.open(name);
	let done;
	sw.handlers.activate({ waitUntil: (p) => { done = p; } });
	await done;
	assert.deepEqual([...sw.caches.stores.keys()].sort(), ["img-pieces-v2", "unrelated"]);
});

test("a random read on a large disk downloads only the pieces in the range", async () => {
	const { bytes, files } = site({ size: 128 * 1024, zero: [], plain: [51] });
	const sw = load(files);
	const start = 51 * 1024 - 100;
	const res = await sw.get("/img/disk.img", { range: `bytes=${start}-${start + 199}` });
	assert.deepEqual(await body(res), bytes.slice(start, start + 200));
	await Promise.all(sw.waited);
	assert.deepEqual(sw.fetched.sort(), ["/img/disk.json", "/img/disk/v1/000050", "/img/disk/v1/000051"]);
});

test("keeps reading ahead for the WebView APK download", async () => {
	const { files } = site({ name: "webview", size: 128 * 1024 });
	const sw = load(files);
	await body(await sw.get("/img/webview.img", { range: "bytes=0-8191" }));
	await Promise.all(sw.waited);
	assert.ok(sw.fetched.includes("/img/webview/v1/000008"));
});
