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

/** The repository paths `doc` names in backticks that do not exist. */
function gonePaths(doc) {
	const gone = [];
	for (const token of new Set(candidates(readFileSync(join(root, doc), "utf8")))) {
		if (SKIPPED.some(([skip]) => skip(token))) continue;
		const patches = missingPatches(token);
		if (patches ? patches.length : !exists(token)) gone.push(`${doc}: ${token}`);
	}
	return gone;
}

test("every repository path the READMEs name in backticks exists", () => {
	assert.deepEqual(READMES.flatMap(gonePaths), []);
});

test("AGENTS.md has at most 80 lines and every repository path it names exists", () => {
	const lines = readFileSync(join(root, "AGENTS.md"), "utf8").trimEnd().split("\n");
	assert.ok(lines.length <= 80, `AGENTS.md has ${lines.length} lines`);
	assert.deepEqual(gonePaths("AGENTS.md"), []);
});

// An invariant ends with "Guard:" and either `test/unit/x.test.mjs` "the start of a test's title"
// (one or more, joined by "and"), "boot only" or "none".
const CITE = /`(test\/(?:unit|e2e)\/[^`]+)` "([^"]+)"/g;

test("every invariant in AGENTS.md names a guard, and each cited test exists with that title", () => {
	const text = readFileSync(join(root, "AGENTS.md"), "utf8");
	const section = /^## Invariants\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? "";
	const items = section.split("\n").filter((l) => l.startsWith("- "));
	assert.ok(items.length > 0, "AGENTS.md has no ## Invariants list");
	const bad = [];
	for (const item of items) {
		const guard = item.split("Guard: ")[1];
		const cites = [...(guard ?? "").matchAll(CITE)];
		if (!guard || (!cites.length && !/^(boot only|none)\.$/.test(guard))) bad.push(`no guard: ${item.slice(0, 60)}`);
		for (const [, file, title] of cites) {
			if (!existsSync(join(root, file))) bad.push(`${file} does not exist`);
			else if (!['test("', "test(`"].some((open) => readFileSync(join(root, file), "utf8").includes(open + title))) bad.push(`${file} has no test "${title}"`);
		}
	}
	assert.deepEqual(bad, []);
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

// The lines that tell a reader which Node runs the project (not the Docker image's Node)
test("the Node version the READMEs ask for is the minimum in package.json's engines.node", () => {
	const min = /^>=(\d+(?:\.\d+)*)$/.exec(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).engines.node)?.[1];
	const stated = READMES.flatMap((f) => readFileSync(join(root, f), "utf8").split("\n").flatMap((line) => {
		const m = /^(?:Node |pnpm install\s+# Node )(\d+(?:\.\d+)*) or newer/.exec(line);
		return m ? [`${f}: ${m[1]}`] : [];
	}));
	assert.ok(min && stated.length, "no engines.node or no Node line in the READMEs");
	assert.deepEqual(stated.filter((s) => !s.endsWith(` ${min}`)), []);
});
