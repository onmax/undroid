// SPDX-License-Identifier: MIT
// A disk image as 1 MiB pieces with a manifest, the form web/sw.js reads:
// img/NAME/VERSION/NNNNNN and img/NAME.json. All-zero pieces are not stored.
// Cutting and gzipping 2 GiB takes minutes, so the pieces are kept in a
// cache directory under the image's SHA-256 and reused while it matches.
import { createHash } from "node:crypto";
import { closeSync, constants, cpSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

export const PIECE = 1 << 20;
// A cache entry is reused only when it was made with these settings
const FORMAT = `piece ${PIECE}, gzip 9 unless over 95%, zlib ${process.versions.zlib}`;

function sha256File(src) {
	const fd = openSync(src, "r");
	const buf = Buffer.alloc(8 << 20);
	const hash = createHash("sha256");
	for (let n; (n = readSync(fd, buf)) > 0;) hash.update(buf.subarray(0, n));
	closeSync(fd);
	return hash.digest("hex");
}

/**
 * @param {string} src the image
 * @param {string} img the site's img/ directory
 * @param {string} name
 * @param {string} cache pieces by image SHA-256
 */
export function writePieces(src, img, name, cache) {
	const sha256 = sha256File(src);
	const entry = join(cache, sha256);
	const index = join(entry, "pieces.json");
	const hit = existsSync(index) && JSON.parse(readFileSync(index, "utf8"));
	const cached = hit?.format === FORMAT;
	const info = cached ? hit : cut(src, entry, sha256);
	const { manifest } = info;
	const dest = join(img, name, manifest.version);
	rmSync(dest, { recursive: true, force: true });
	mkdirSync(join(img, name), { recursive: true });
	cpSync(join(entry, "pieces"), dest, { recursive: true, mode: constants.COPYFILE_FICLONE });
	writeFileSync(join(img, `${name}.json`), JSON.stringify(manifest));
	return { ...info, sha256, cached };
}

function cut(src, entry, sha256) {
	const size = statSync(src).size;
	const tmp = `${entry}.tmp`;
	rmSync(tmp, { recursive: true, force: true });
	mkdirSync(join(tmp, "pieces"), { recursive: true });
	const fd = openSync(src, "r");
	const buf = Buffer.alloc(PIECE);
	/** @type {number[]} */
	const zero = [];
	/** @type {number[]} */
	const plain = [];
	let stored = 0, storedBytes = 0, rawBytes = 0;
	for (let i = 0, off = 0; off < size; i++, off += PIECE) {
		const n = readSync(fd, buf, 0, Math.min(PIECE, size - off), off);
		const p = buf.subarray(0, n);
		if (!p.some((b) => b !== 0)) { zero.push(i); continue; }
		rawBytes += p.length;
		// gzip: Cloudflare will not compress these binary pieces itself, and
		// ext4 is ~2× smaller this way. Pieces that do not shrink stay raw
		// (`plain`) so the service worker does not gunzip them.
		const gz = gzipSync(p, { level: 9 });
		const body = gz.length < p.length * 0.95 ? gz : (plain.push(i), p);
		writeFileSync(join(tmp, "pieces", String(i).padStart(6, "0")), body);
		stored++;
		storedBytes += body.length;
	}
	closeSync(fd);
	const manifest = { size, piece: PIECE, version: sha256.slice(0, 16), zero, encoding: "gzip", plain };
	const info = { format: FORMAT, manifest, stored, storedBytes, rawBytes };
	writeFileSync(join(tmp, "pieces.json"), JSON.stringify(info));
	rmSync(entry, { recursive: true, force: true });
	renameSync(tmp, entry);
	return info;
}
