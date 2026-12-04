// SPDX-License-Identifier: MIT
// Service worker for the hosted page (static hosting, e.g. Cloudflare Pages):
// the disk images are stored as 1 MiB pieces (img/NAME/NNNNNN, made by
// scripts/build-site.mjs; files of at most 25 MiB on Pages) with a manifest
// (img/NAME.json: size, piece size, version, the pieces that are all zeros
// and not stored). The page reads img/NAME.img with Range requests, as from
// one file; this worker answers them from the pieces, which it keeps in the
// Cache API: a return visit downloads nothing it has read before.
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
const CACHE = "img-pieces-v2";
const manifests = new Map();

sw.addEventListener("install", () => sw.skipWaiting());
sw.addEventListener("activate", (e) => {
	e.waitUntil((async () => {
		// Pieces of image versions no manifest names any more are dropped as
		// the page opens those manifests (see prune()); old caches here
		for (const k of await caches.keys()) if (k.startsWith("img-pieces-") && k !== CACHE) await caches.delete(k);
		await sw.clients.claim();
	})());
});

async function manifest(base) {
	let m = manifests.get(base);
	if (!m) {
		m = fetch(`${base}.json`, { cache: "no-cache" }).then(async (r) => {
			if (!r.ok) throw new Error(`${base}.json: HTTP ${r.status}`);
			const j = await r.json();
			j.zero = new Set(j.zero || []);
			j.plain = new Set(j.plain || []);
			prune(base, j.version).catch(() => {});
			return j;
		});
		manifests.set(base, m);
		m.catch(() => manifests.delete(base));
	}
	return m;
}

// Drops the cached pieces of this image's other versions (pieces live under
// img/NAME/VERSION/, so a new image version would otherwise leave the old
// one's pieces in the visitor's storage for good)
async function prune(base, version) {
	const all = new URL(`${base}/`, location.href).href;
	const keep = new URL(`${base}/${version}/`, location.href).href;
	const cache = await caches.open(CACHE);
	for (const req of await cache.keys()) {
		if (req.url.startsWith(all) && !req.url.startsWith(keep)) await cache.delete(req);
	}
}

// Pieces being downloaded (one download per piece), and how far to read
// ahead after a piece that was not cached: each piece is its own request,
// so one at a time is bound by the network's latency, not its bandwidth
const inflight = new Map();
const AHEAD = 8;
const pieceUrl = (base, m, i) => `${base}/${m.version}/${String(i).padStart(6, "0")}`;

async function gunzip(bytes) {
	const out = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
	return new Uint8Array(out);
}

// The bytes are answered as soon as they are here; the cache write goes to
// waitUntil, which keeps the worker alive until it is done
function download(url, encoded, length, waitUntil) {
	let p = inflight.get(url);
	if (!p) {
		p = (async () => {
			const r = await fetch(url);
			if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
			let bytes = new Uint8Array(await r.arrayBuffer());
			if (encoded) bytes = await gunzip(bytes);
			// A short piece would be served zero-filled and kept until the next image version
			if (bytes.length !== length) throw new Error(`${url}: ${bytes.length} bytes, not ${length}`);
			return bytes;
		})();
		const stored = p.then(async (bytes) => (await caches.open(CACHE)).put(url, new Response(bytes))).catch(() => {}); // full storage: still served
		waitUntil(stored);
		inflight.set(url, p);
		stored.finally(() => inflight.delete(url));
	}
	return p;
}

async function cached(url) {
	const r = await (await caches.open(CACHE)).match(url);
	return r ? new Uint8Array(await r.arrayBuffer()) : null;
}

async function piece(base, m, i, waitUntil) {
	const length = (i) => Math.min(m.piece, m.size - i * m.piece);
	if (m.zero.has(i)) return new Uint8Array(length(i));
	const url = pieceUrl(base, m, i);
	const have = inflight.has(url) ? null : await cached(url);
	if (have) return have;
	const encoded = (i) => m.encoding === "gzip" && !m.plain.has(i);
	// A miss: read the next pieces ahead too (Android reads files mostly in order)
	for (let k = i + 1; k <= i + AHEAD && k * m.piece < m.size; k++) {
		if (m.zero.has(k)) continue;
		const u = pieceUrl(base, m, k);
		if (inflight.has(u)) continue;
		waitUntil(cached(u).then((c) => c || download(u, encoded(k), length(k), waitUntil)).catch(() => {}));
	}
	return download(url, encoded(i), length(i), waitUntil);
}

async function serve(req, base, waitUntil) {
	const m = await manifest(base);
	const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") || "");
	let start = 0, end = m.size - 1;
	if (range) {
		start = Number(range[1]);
		if (range[2] !== "") end = Math.min(Number(range[2]), m.size - 1);
		else end = Math.min(m.size - 1, start + 16 * m.piece - 1); // open-ended: a bounded answer
	} else if (m.size > 64 * m.piece) {
		end = Math.min(m.size - 1, 16 * m.piece - 1);
	}
	// No Range header (a prefetch of a small image): all of it, as 200
	const whole = !range && end === m.size - 1;
	if (start > end || start >= m.size) {
		return new Response(null, { status: 416, headers: { "content-range": `bytes */${m.size}` } });
	}
	const out = new Uint8Array(end - start + 1);
	const p0 = Math.floor(start / m.piece), p1 = Math.floor(end / m.piece);
	const parts = await Promise.all(Array.from({ length: p1 - p0 + 1 }, (_, k) => piece(base, m, p0 + k, waitUntil)));
	for (let k = 0; k < parts.length; k++) {
		const pStart = (p0 + k) * m.piece;
		const from = Math.max(start, pStart), to = Math.min(end, pStart + parts[k].length - 1);
		out.set(parts[k].subarray(from - pStart, to - pStart + 1), from - start);
	}
	return new Response(out, {
		status: whole ? 200 : 206,
		headers: {
			"content-type": "application/octet-stream",
			"content-length": String(out.length),
			...(whole ? {} : { "content-range": `bytes ${start}-${end}/${m.size}` }),
			"accept-ranges": "bytes",
			etag: `"${m.version}"`,
			"cross-origin-resource-policy": "same-origin",
		},
	});
}

sw.addEventListener("fetch", (e) => {
	const url = new URL(e.request.url);
	if (url.origin !== location.origin || e.request.method !== "GET") return;
	const m = /^(.*\/img\/[a-z0-9_-]+)\.img$/.exec(url.pathname);
	if (!m) return;
	e.respondWith(serve(e.request, m[1], (p) => e.waitUntil(p)).catch((err) => new Response(String(err?.message || err), { status: 502 })));
});
