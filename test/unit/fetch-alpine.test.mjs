import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs a copy of the script in a fixture tree whose "unkernel/node" is a stub.
function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "undroid-alpine-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "web"));
	mkdirSync(join(root, "scripts"));
	mkdirSync(join(root, "distros"));
	mkdirSync(join(root, "node_modules/unkernel"), { recursive: true });
	copyFileSync(new URL("../../web/files.js", import.meta.url), join(root, "web/files.js"));
	copyFileSync(new URL("../../scripts/fetch-alpine.mjs", import.meta.url), join(root, "scripts/fetch-alpine.mjs"));
	const published = join(root, "download/alpine.erofs");
	mkdirSync(join(root, "download"));
	writeFileSync(published, "fixture");
	writeFileSync(join(root, "node_modules/unkernel/package.json"), JSON.stringify({ name: "unkernel", type: "module", exports: { "./node": "./node.mjs" } }));
	writeFileSync(join(root, "node_modules/unkernel/node.mjs"), `export const fetchDistro = async () => ${JSON.stringify(published)};`);
	return { root, published, dest: join(root, "distros/alpine.erofs") };
}

const run = (root) => execFileSync(process.execPath, [join(root, "scripts/fetch-alpine.mjs")], { encoding: "utf8" });

test("fetch-alpine replaces a dangling distros symlink", (t) => {
	const { root, published, dest } = fixture(t);
	symlinkSync(join(root, "removed-cache/alpine.erofs"), dest);

	run(root);

	assert.equal(readlinkSync(dest), published);
});

test("fetch-alpine replaces a regular file and an existing link", (t) => {
	const { root, published, dest } = fixture(t);
	writeFileSync(dest, "old");
	run(root);
	assert.equal(lstatSync(dest).isSymbolicLink(), true);
	run(root);
	assert.equal(readlinkSync(dest), published);
});
