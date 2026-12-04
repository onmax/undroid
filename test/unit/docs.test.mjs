import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../..", import.meta.url).pathname;
const READMES = ["README.md", "docker/README.md"];

// Names the READMEs put in backticks that are not files of this repository.
/** @type {[(token: string) => boolean, string][]} */
const SKIPPED = [
	[(t) => /[*<>]|:\/\//.test(t), "a glob, a placeholder or a URL"],
	[(t) => /^(run|distros|\.build)\//.test(t), "build output that .gitignore leaves out"],
	[(t) => t.startsWith("/"), "a path inside the guest or on the web server"],
	[(t) => /^(android|vendor|lib|oat|kernel)\//.test(t), "a path in the Docker volume, the unkernel checkout or an Android image"],
	[(t) => /\.(img|cpio|wasm|gz|zip|apk)$/.test(t) && !t.includes("/"), "a built file or a download, not in git"],
	[(t) => /^(kw_.*\.config|.*-permissions-aurora\.xml|com\.google\..*\.xml|init\..*\.rc)$/.test(t), "a kernel config fragment or an Android file made at build time"],
];

// What a bare name such as `android-init.sh` may be relative to.
const BARE_DIRS = ["", "docker", "docker/microg", "scripts", "web", "cloudflare"];
const FILE = /\.(sh|py|c|mjs|js|json|md|xml|rc|config|dex|img|cpio|wasm|gz|zip|apk|txt|png)$/;
const REPO_DIR = /^(docker|scripts|web|patches|cloudflare|distros|test|run|\.build)\//;

function candidates(text) {
	return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((t) => !/[\s=]/.test(t) && (FILE.test(t) || REPO_DIR.test(t)));
}

const patchFiles = (kind) => readdirSync(join(root, "patches", kind)).filter((f) => f.endsWith(".patch"));

/** `patches/kernel/0004` or `patches/kernel/0008-0009`: each number must be a patch. */
function missingPatches(token) {
	const m = /^patches\/(kernel|unkernel)\/(\d{4})(?:-(\d{4}))?$/.exec(token);
	if (!m) return null;
	const files = patchFiles(m[1]);
	const out = [];
	for (let n = Number(m[2]); n <= Number(m[3] ?? m[2]); n++) {
		const prefix = String(n).padStart(4, "0");
		if (!files.some((f) => f.startsWith(`${prefix}-`))) out.push(`${m[1]}/${prefix}`);
	}
	return out;
}

function exists(token) {
	const path = token.replace(/\/$/, "");
	if (path.includes("/") || !FILE.test(path)) return existsSync(join(root, path));
	return BARE_DIRS.some((dir) => existsSync(join(root, dir, path)));
}

test("every repository path the READMEs name in backticks exists", () => {
	const gone = [];
	for (const readme of READMES) {
		for (const token of new Set(candidates(readFileSync(join(root, readme), "utf8")))) {
			if (SKIPPED.some(([skip]) => skip(token))) continue;
			const patches = missingPatches(token);
			if (patches ? patches.length : !exists(token)) gone.push(`${readme}: ${token}`);
		}
	}
	assert.deepEqual(gone, []);
});

test("a patch count in a README is the number of files in patches/kernel", () => {
	const have = patchFiles("kernel").length;
	let stated = 0;
	for (const readme of READMES) {
		for (const m of readFileSync(join(root, readme), "utf8").matchAll(/\b(\d+) kernel patches\b/g)) {
			stated++;
			assert.equal(Number(m[1]), have, `${readme} says ${m[0]}, patches/kernel has ${have}`);
		}
	}
	assert.ok(stated > 0, "no README states a kernel patch count");
});

test("every patch in patches/kernel is described in docker/README.md", () => {
	const text = readFileSync(join(root, "docker/README.md"), "utf8");
	const named = new Set();
	for (const m of text.matchAll(/`patches\/kernel\/(\d{4})(?:-(\d{4}))?`/g)) {
		for (let n = Number(m[1]); n <= Number(m[2] ?? m[1]); n++) named.add(String(n).padStart(4, "0"));
	}
	const unnamed = patchFiles("kernel").filter((f) => !named.has(f.slice(0, 4)));
	assert.deepEqual(unnamed, []);
});
