// SPDX-License-Identifier: MIT
// The built files in run/ that scripts/build-site.mjs needs, pinned by
// images.json and stored zstd-compressed as assets of a GitHub release.
//   node scripts/images.mjs fetch     download them into run/
//   node scripts/images.mjs publish   upload run/'s files as a release, rewrite images.json
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { constants, createZstdCompress, createZstdDecompress } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = join(root, "images.json");
const RUN = join(root, "run");
const GITHUB_MAX_ASSET = 2 * 1024 ** 3;

export function siteInputs(androidJs) {
	const template = /template: "\.\/([^"]+)"/.exec(androidJs)[1];
	return {
		template,
		required: ["kernel.wasm", "base.cpio", template, "system.img", "vendor.img"],
		optional: ["webview.apk"],
	};
}

const hashing = (hash) => new Transform({
	transform(chunk, _encoding, done) {
		hash.update(chunk);
		done(null, chunk);
	},
});

async function sha256File(path) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
}

const matchesPin = async (path, pin) => statSync(path).size === pin.size && (await sha256File(path)) === pin.sha256;

export async function fetchImages({ manifest, dir, log = console.log }) {
	mkdirSync(dir, { recursive: true });
	await Promise.all(Object.entries(manifest.files).map(async ([name, pin]) => {
		const dest = join(dir, name);
		if (existsSync(dest)) {
			if (await matchesPin(dest, pin)) return log(`${name}: already pinned version`);
			throw new Error(`${dest} differs from images.json; move it away, or publish it with pnpm run publish-images`);
		}
		const url = `${manifest.release}/${name}.zst`;
		const res = await fetch(url);
		if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
		const part = `${dest}.${randomUUID()}.part`;
		const hash = createHash("sha256");
		try {
			await pipeline(Readable.fromWeb(/** @type {import("node:stream/web").ReadableStream} */ (res.body)), createZstdDecompress(), hashing(hash), createWriteStream(part));
			const sha256 = hash.digest("hex");
			const size = statSync(part).size;
			if (sha256 !== pin.sha256 || size !== pin.size)
				throw new Error(`${name}: got sha256 ${sha256} (${size} bytes), images.json pins ${pin.sha256} (${pin.size} bytes)`);
			renameSync(part, dest);
		} finally {
			rmSync(part, { force: true });
		}
		log(`${name}: ${(pin.size / 1048576).toFixed(1)} MiB`);
	}));
}

/** @param {string} tag @param {string[]} names @param {string[]} assetNames the asset names the release has */
export function assertReleaseAssets(tag, names, assetNames) {
	const missing = names.filter((name) => !assetNames.includes(`${name}.zst`));
	if (missing.length) throw new Error(`release ${tag} lacks ${missing.map((name) => `${name}.zst`).join(", ")}; delete it with gh release delete ${tag} --cleanup-tag and publish again`);
}

const gh = (args) => execFileSync("gh", args, { cwd: root, encoding: "utf8" }).trim();

async function publish() {
	const { required, optional } = siteInputs(readFileSync(join(root, "web/android.js"), "utf8"));
	const missing = required.filter((name) => !existsSync(join(RUN, name)));
	if (missing.length) throw new Error(`run/ lacks ${missing.join(", ")}`);
	const names = [...required, ...optional.filter((name) => existsSync(join(RUN, name)))];

	const files = {};
	for (const name of names) {
		const src = join(RUN, name);
		files[name] = { size: statSync(src).size, sha256: await sha256File(src) };
	}
	const tag = `images-${createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12)}`;
	const repo = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);

	const existing = spawnSync("gh", ["release", "view", tag, "--repo", repo, "--json", "assets", "--jq", ".assets[].name"], { cwd: root, encoding: "utf8" });
	if (existing.status === 0) {
		assertReleaseAssets(tag, names, existing.stdout.split("\n"));
		console.log(`${repo} already has release ${tag}`);
	} else {
		const staging = join(root, ".build/images");
		rmSync(staging, { recursive: true, force: true });
		mkdirSync(staging, { recursive: true });
		const assets = [];
		for (const name of names) {
			const asset = join(staging, `${name}.zst`);
			await pipeline(createReadStream(join(RUN, name)), createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: 9 } }), createWriteStream(asset));
			const size = statSync(asset).size;
			if (size >= GITHUB_MAX_ASSET) throw new Error(`${name}.zst is ${size} bytes; GitHub release assets must be under 2 GiB`);
			console.log(`${name}: ${(files[name].size / 1048576).toFixed(1)} MiB, zstd ${(size / 1048576).toFixed(1)} MiB`);
			assets.push(asset);
		}
		gh(["release", "create", tag, "--repo", repo, "--latest=false", "--title", tag,
			"--notes", "Built files from run/ that the site build needs, pinned by images.json. `pnpm run fetch-images` downloads them.",
			...assets]);
		rmSync(staging, { recursive: true, force: true });
		console.log(`released ${tag}`);
	}

	writeFileSync(MANIFEST, `${JSON.stringify({ release: `https://github.com/${repo}/releases/download/${tag}`, files }, null, "\t")}\n`);
	console.log(`wrote images.json; commit it so the next deploy uses ${tag}`);
}

if (import.meta.main) {
	const command = process.argv[2];
	if (command === "fetch") await fetchImages({ manifest: JSON.parse(readFileSync(MANIFEST, "utf8")), dir: RUN });
	else if (command === "publish") await publish();
	else {
		console.error("usage: node scripts/images.mjs fetch|publish");
		process.exit(2);
	}
}
