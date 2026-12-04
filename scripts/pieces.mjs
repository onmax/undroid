// SPDX-License-Identifier: MIT
// A disk image as 1 MiB pieces with a manifest, the form web/sw.js reads:
// img/NAME/VERSION/NNNNNN and img/NAME.json. All-zero pieces are not stored.
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

export const PIECE = 1 << 20;

/**
 * @param {string} src the image
 * @param {string} img the site's img/ directory
 * @param {string} name
 */
export function writePieces(src, img, name) {
	const size = statSync(src).size;
	const tmp = join(img, `${name}.tmp`);
	rmSync(tmp, { recursive: true, force: true });
	mkdirSync(tmp, { recursive: true });
	const fd = openSync(src, "r");
	const buf = Buffer.alloc(PIECE);
	const hash = createHash("sha256");
	/** @type {number[]} */
	const zero = [];
	/** @type {number[]} */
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
	const dest = join(img, name, version);
	rmSync(dest, { recursive: true, force: true });
	mkdirSync(join(img, name), { recursive: true });
	renameSync(tmp, dest);
	const manifest = { size, piece: PIECE, version, zero, encoding: "gzip", plain };
	writeFileSync(join(img, `${name}.json`), JSON.stringify(manifest));
	return { manifest, stored, storedBytes, rawBytes };
}
