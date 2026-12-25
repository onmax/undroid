// SPDX-License-Identifier: MIT
// Make the Android page's /data template: a disk image (the pre-booted
// data.img, android-preboot.sh) as a gzipped kwsparse image, the format of
// the unkernel SDK's data disks ({ kind: "data", template }). Only the
// blocks that are not all zeros are kept; the page's disk is made this
// size and filled from it on a visitor's first boot.
//   node scripts/make-data-template.mjs data.img data.kwsparse.gz
import { createHash, randomUUID } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { constants, createGunzip, createGzip } from "node:zlib";
import { isZeroBlock, kwsparseHeader } from "unkernel";

const [src, out] = process.argv.slice(2);
if (!src || !out) {
	console.error("usage: make-data-template.mjs IMAGE OUT.kwsparse.gz");
	process.exit(2);
}
const BS = 4096;
const fd = openSync(src, "r");
const size = fstatSync(fd).size;
const indices = [];
const chunk = BS * 256;
function read(offset, length) {
	const buf = Buffer.alloc(length);
	for (let n = 0; n < length;) {
		const bytes = readSync(fd, buf, n, length - n, offset + n);
		if (!bytes) throw new Error(`unexpected end of ${src}`);
		n += bytes;
	}
	return buf;
}

// The header lists all block indices before the first byte of payload.
for (let off = 0; off < size; off += chunk) {
	const buf = read(off, Math.min(chunk, size - off));
	for (let b = 0; b < buf.length; b += BS)
		if (!isZeroBlock(buf.subarray(b, b + BS))) indices.push((off + b) / BS);
}
const header = kwsparseHeader(size, BS, indices);
const sent = createHash("sha256");
function* sparse() {
	sent.update(header);
	yield header;
	for (let i = 0; i < indices.length;) {
		const start = indices[i++];
		let count = 1;
		while (count * BS < chunk && indices[i] === start + count) {
			count++;
			i++;
		}
		const buf = read(start * BS, count * BS);
		sent.update(buf);
		yield buf;
	}
}

mkdirSync(dirname(out), { recursive: true });
const part = out + "." + randomUUID() + ".part";
try {
	await pipeline(sparse(), createGzip({ level: constants.Z_BEST_COMPRESSION }), createWriteStream(part));
	const back = createHash("sha256");
	await pipeline(createReadStream(part), createGunzip(), async (source) => {
		for await (const bytes of source) back.update(bytes);
	});
	if (!back.digest().equals(sent.digest())) throw new Error("template does not inflate back");
	renameSync(part, out);
} finally {
	closeSync(fd);
	rmSync(part, { force: true });
}
const raw = header.length + indices.length * BS;
const mb = (n) => (n / 1048576).toFixed(1);
console.log(`${out}: ${indices.length} blocks (${mb(indices.length * BS)} MiB) of a ${mb(size)} MiB disk; ` +
	`kwsparse ${mb(raw)} MiB, gzipped ${mb(statSync(out).size)} MiB`);
