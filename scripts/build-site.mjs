// SPDX-License-Identifier: MIT
// Build the Android page as a static site for Cloudflare Pages (or any
// static host): the page, the unkernel SDK, wland, the kernel, the guest's
// scripts, the /data template, Alpine, and the disk images as 1 MiB pieces
// with manifests (read through the page's service worker, sw.js; Pages
// files are at most 25 MiB). All-zero pieces are not stored.
//   node scripts/build-site.mjs [OUT, default .build/site] [WEB, default run]
import { createHash } from "node:crypto";
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { siteInputs } from "./images.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] || join(root, ".build/site"));
const web = resolve(process.argv[3] || join(root, "run"));
const PIECE = 1 << 20;
const MAX_FILE = 25 * 1024 * 1024;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const copy = (src, dst, opts = {}) => {
	mkdirSync(dirname(join(out, dst)), { recursive: true });
	cpSync(src, join(out, dst), { recursive: true, dereference: true, ...opts });
};

// The page. {{ORIGIN}} is rewritten so canonical / Open Graph / sitemap URLs
// are absolute (social crawlers will not fetch og:image with a relative URL).
const page = join(root, "web");
const origin = (process.env.SITE_ORIGIN || "https://undroid.run").replace(/\/$/, "");
console.log(`origin ${origin}`);
// Cloudflare Web Analytics beacon (public site token; Dashboard → Web Analytics
// → Manage site for this hostname). Injected only into the hosted HTML, not
// the page in web/. workers.dev is not a proxied zone, so
// Cloudflare cannot auto-insert the snippet.
const CF_BEACON_TOKEN = process.env.CF_BEACON_TOKEN || "";
const pageText = [
	"index.html",
	"robots.txt",
	"sitemap.xml",
	"llms.txt",
	"manifest.webmanifest",
];
const pageBin = [
	"android.js",
	"screen.js",
	"input.js",
	"sw.js",
	"favicon.svg",
	"og.png",
	"apple-touch-icon.png",
	"icon-192.png",
	"icon-512.png",
	"fonts",
];
for (const f of pageText) {
	const src = join(page, f);
	if (!existsSync(src)) throw new Error(`missing ${f}`);
	let text = readFileSync(src, "utf8").replaceAll("{{ORIGIN}}", origin);
	if (f === "index.html" && CF_BEACON_TOKEN) {
		const snippet = `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: CF_BEACON_TOKEN })}'></script>\n`;
		if (!text.includes("static.cloudflareinsights.com/beacon.min.js"))
			text = text.replace("</body>", `${snippet}</body>`);
	}
	writeFileSync(join(out, f), text);
}
console.log(CF_BEACON_TOKEN ? "web analytics beacon on" : "web analytics beacon skipped (set CF_BEACON_TOKEN)");
for (const f of pageBin) copy(join(page, f), f);

// The SDK: the browser side only (no type declarations, no Node or CLI
// entry points, no bundled kernel — the page ships kernel.wasm instead)
const sdk = join(root, "node_modules/unkernel/dist");
copy(sdk, "sdk", { filter: (p) => !/\.d\.mts$/.test(p) && !/[/\\](cli|node)\.mjs$/.test(p) && !/unkernel\.wasm$/.test(p) });
copy(join(root, "node_modules/wland/dist"), "wland", { filter: (p) => !/\.d\.ts$|\.map$/.test(p) });

// The kernel, initramfs, /data template, Alpine (the page names its file)
const js = readFileSync(join(page, "android.js"), "utf8");
for (const f of ["kernel.wasm", "base.cpio"]) copy(join(web, f), f);
// Pages files are at most 25 MiB, so the /data template ships as parts
// (TEMPLATE.0, TEMPLATE.1, ...) with TEMPLATE.json, and the page joins them
const { template } = siteInputs(js);
const TEMPLATE_PART = 16 * 1024 * 1024;
const templateBytes = readFileSync(join(web, template));
const templateParts = Math.ceil(templateBytes.length / TEMPLATE_PART);
for (let i = 0; i < templateParts; i++)
	writeFileSync(join(out, `${template}.${i}`), templateBytes.subarray(i * TEMPLATE_PART, (i + 1) * TEMPLATE_PART));
writeFileSync(join(out, `${template}.json`), JSON.stringify({ size: templateBytes.length, parts: templateParts }));
console.log(`${template}: ${(templateBytes.length / 1048576).toFixed(1)} MiB in ${templateParts} parts`);
const distro = /const DISTRO = "\/distros\/([^"]+)"/.exec(js)[1];

// The scripts the page copies into the guest (its SCRIPTS list)
const scripts = /const SCRIPTS = \[([^\]]+)\]/.exec(js)[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
for (const f of scripts) copy(join(root, "docker", f), `scripts/${f}`);

// The disk images as pieces: img/NAME/VERSION/NNNNNN and img/NAME.json
function pieces(name, src) {
	const size = statSync(src).size;
	const tmp = join(out, "img", `${name}.tmp`);
	mkdirSync(tmp, { recursive: true });
	const fd = openSync(src, "r");
	const buf = Buffer.alloc(PIECE);
	const hash = createHash("sha256");
	const zero = [];
	const plain = [];
	let stored = 0, storedBytes = 0, rawBytes = 0;
	for (let i = 0, off = 0; off < size; i++, off += PIECE) {
		const n = readSync(fd, buf, 0, Math.min(PIECE, size - off), off);
		const p = buf.subarray(0, n);
		hash.update(p);
		if (!p.some((b) => b !== 0)) { zero.push(i); continue; }
		rawBytes += p.length;
		// gzip: Cloudflare will not compress these binary pieces itself, and
		// ext4 is ~2× smaller this way. Pieces that do not shrink stay raw
		// (`plain`) so the service worker does not gunzip them.
		const gz = gzipSync(p, { level: 9 });
		const body = gz.length < p.length * 0.95 ? gz : (plain.push(i), p);
		writeFileSync(join(tmp, String(i).padStart(6, "0")), body);
		stored++;
		storedBytes += body.length;
	}
	closeSync(fd);
	const version = hash.digest("hex").slice(0, 16);
	mkdirSync(join(out, "img", name), { recursive: true });
	renameSync(tmp, join(out, "img", name, version));
	writeFileSync(join(out, "img", `${name}.json`), JSON.stringify({
		size, piece: PIECE, version, zero, encoding: "gzip", plain,
	}));
	console.log(`img/${name}: ${(size / 1048576).toFixed(0)} MiB image, ${stored} pieces, ${zero.length} all-zero, gzip ${(storedBytes / 1048576).toFixed(0)} MiB (${rawBytes ? ((storedBytes / rawBytes) * 100).toFixed(0) : "?"}%) version ${version}`);
}
pieces("system", join(web, "system.img"));
pieces("vendor", join(web, "vendor.img"));
// Alpine too: every disk goes through the service worker, as static hosts
// need not answer Range requests
pieces("alpine", join(root, "distros", distro));
// WebView is optional: a home-screen shortcut downloads it on demand
const webview = join(web, "webview.apk");
if (existsSync(webview)) pieces("webview", webview);
else console.log("img/webview: skipped (run scripts/prepare-webview.sh)");

// Cloudflare Pages headers: cross-origin isolation (shared memory for the
// guest's CPUs), and long caching for content-addressed files
writeFileSync(join(out, "_headers"), `/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  X-Content-Type-Options: nosniff

# Social crawlers fetch these as cross-origin resources; CORP same-origin
# on /* would blank the link preview.
/og.png
  Cross-Origin-Resource-Policy: cross-origin
  Cache-Control: public, max-age=86400

/favicon.svg
  Cross-Origin-Resource-Policy: cross-origin

/apple-touch-icon.png
  Cross-Origin-Resource-Policy: cross-origin

/icon-192.png
  Cross-Origin-Resource-Policy: cross-origin

/icon-512.png
  Cross-Origin-Resource-Policy: cross-origin

/robots.txt
  Cross-Origin-Resource-Policy: cross-origin

/sitemap.xml
  Cross-Origin-Resource-Policy: cross-origin

/llms.txt
  Cross-Origin-Resource-Policy: cross-origin

/img/system/*
  Cache-Control: public, max-age=31536000, immutable

/img/vendor/*
  Cache-Control: public, max-age=31536000, immutable

/img/alpine/*
  Cache-Control: public, max-age=31536000, immutable

/img/webview/*
  Cache-Control: public, max-age=31536000, immutable
`);

// Check the host's limits: Pages files at most 25 MiB, 20,000 files
let files = 0, bytes = 0, biggestName = "", biggestSize = 0;
const walk = (d) => {
	for (const e of readdirSync(d, { withFileTypes: true })) {
		const p = join(d, e.name);
		if (e.isDirectory()) walk(p);
		else {
			const s = statSync(p).size;
			files++; bytes += s;
			if (s > biggestSize) { biggestName = p.slice(out.length + 1); biggestSize = s; }
		}
	}
};

walk(out);
console.log(`${out}: ${files} files, ${(bytes / 1048576).toFixed(0)} MiB; biggest ${biggestName} (${(biggestSize / 1048576).toFixed(1)} MiB)`);
if (biggestSize > MAX_FILE) throw new Error(`${biggestName} is over Pages' 25 MiB file limit`);
if (files > 20000) throw new Error("over Pages' 20,000 file limit");
if (!existsSync(join(out, "index.html"))) throw new Error("no index.html");
