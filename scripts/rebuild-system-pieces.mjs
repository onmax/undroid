// Rebuild only img/system pieces into an existing .build/site (do not wipe alpine/vendor).
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] || join(root, ".build/site"));
const src = resolve(process.argv[3] || join(root, "run/system.img"));
const PIECE = 1 << 19; // as in build-site.mjs
const name = "system";
const size = statSync(src).size;
const tmp = join(out, "img", `${name}.tmp`);
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const fd = openSync(src, "r");
const buf = Buffer.alloc(PIECE);
const hash = createHash("sha256").update(`${PIECE}\n`);
const zero = [];
const plain = [];
let stored = 0, storedBytes = 0;
for (let i = 0, off = 0; off < size; i++, off += PIECE) {
	const n = readSync(fd, buf, 0, Math.min(PIECE, size - off), off);
	const p = buf.subarray(0, n);
	hash.update(p);
	if (!p.some((b) => b !== 0)) { zero.push(i); continue; }
	const gz = gzipSync(p, { level: 9 });
	const body = gz.length < p.length * 0.95 ? gz : (plain.push(i), p);
	writeFileSync(join(tmp, String(i).padStart(6, "0")), body);
	stored++;
	storedBytes += body.length;
}
closeSync(fd);
const version = hash.digest("hex").slice(0, 16);
const dest = join(out, "img", name, version);
rmSync(dest, { recursive: true, force: true });
mkdirSync(join(out, "img", name), { recursive: true });
renameSync(tmp, dest);
writeFileSync(join(out, "img", `${name}.json`), JSON.stringify({
	size, piece: PIECE, version, zero, encoding: "gzip", plain,
}));
console.log(`img/${name}: ${(size / 1048576).toFixed(0)} MiB image, ${stored} pieces, ${zero.length} all-zero, gzip ${(storedBytes / 1048576).toFixed(0)} MiB version ${version}`);
