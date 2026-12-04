// SPDX-License-Identifier: MIT
// Make the Android page's /data template: a disk image (the pre-booted
// data.img, android-preboot.sh) as a gzipped kwsparse image, the format of
// the unkernel SDK's data disks ({ kind: "data", template }). Only the
// blocks that are not all zeros are kept; the page's disk is made this
// size and filled from it on a visitor's first boot. The image is read
// twice (the kwsparse header lists the blocks before their data) and
// streamed through gzip, so memory does not grow with the image.
//   node scripts/make-data-template.mjs data.img data.kwsparse.gz
import { createHash } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, fstatSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createGunzip, createGzip } from "node:zlib";
import { kwsparseHeader } from "unkernel";

const BS = 4096;
const ZERO = Buffer.alloc(BS);

/**
 * @param {string} src
 * @param {string} out
 */
export async function makeDataTemplate(src, out) {
	const fd = openSync(src, "r");
	const size = fstatSync(fd).size;
	/** @type {number[]} */
	const indices = [];
	const buf = Buffer.alloc(BS * 256);
	for (let off = 0; off < size; off += buf.length) {
		const n = readSync(fd, buf, 0, Math.min(buf.length, size - off), off);
		for (let b = 0; b < n; b += BS) {
			const blk = buf.subarray(b, b + BS);
			if (!blk.equals(ZERO.subarray(0, blk.length))) indices.push((off + b) / BS);
		}
	}
	const head = kwsparseHeader(size, BS, indices);
	const sent = createHash("sha256");
	function* kwsparse() {
		sent.update(head);
		yield head;
		for (const i of indices) {
			const blk = Buffer.allocUnsafe(BS);
			readSync(fd, blk, 0, BS, i * BS);
			sent.update(blk);
			yield blk;
		}
	}
	mkdirSync(dirname(out), { recursive: true });
	await pipeline(Readable.from(kwsparse()), createGzip({ level: constants.Z_BEST_COMPRESSION }), createWriteStream(out));
	closeSync(fd);
	// Check: it inflates back to the same kwsparse bytes
	const back = createHash("sha256");
	await pipeline(createReadStream(out), createGunzip(), async (source) => {
		for await (const chunk of source) back.update(chunk);
	});
	if (back.digest("hex") !== sent.digest("hex")) throw new Error("template does not inflate back");
	return { size, blocks: indices.length, raw: head.length + indices.length * BS, gz: statSync(out).size };
}

if (import.meta.main) {
	const [src, out] = process.argv.slice(2);
	if (!src || !out) {
		console.error("usage: make-data-template.mjs IMAGE OUT.kwsparse.gz");
		process.exit(2);
	}
	const t = await makeDataTemplate(src, out);
	const mb = (n) => (n / 1048576).toFixed(1);
	console.log(`${out}: ${t.blocks} blocks (${mb(t.blocks * BS)} MiB) of a ${mb(t.size)} MiB disk; ` +
		`kwsparse ${mb(t.raw)} MiB, gzipped ${mb(t.gz)} MiB`);
}
