import { test } from "node:test";
import assert from "node:assert/strict";
import { copyScripts, startInit } from "../../web/boot.js";

/**
 * A fake guest and server: exec records each command and its input; fetch
 * serves `files` (a missing one is a 404 with a body, as a real server's).
 */
function setup(files = {}) {
	const calls = [];
	const exec = async (cmd, opts = {}) => {
		calls.push({ cmd, input: opts.input });
		return { exitCode: 0, stdout: "", stderr: "" };
	};
	const fetched = [];
	const fetchFn = async (url) => {
		fetched.push(url);
		const name = url.slice(url.lastIndexOf("/") + 1);
		const body = files[name];
		const bytes = new TextEncoder().encode(body ?? "<!doctype html>404 Not Found");
		return {
			ok: body !== undefined,
			status: body !== undefined ? 200 : 404,
			text: async () => new TextDecoder().decode(bytes),
			arrayBuffer: async () => bytes.buffer,
		};
	};
	const logged = [];
	return { calls, exec, fetchFn, fetched, logged, log: (s) => logged.push(s) };
}

test("each script ends up in /mnt/host with its content", async () => {
	const f = setup({ "a.sh": "echo a\n", "b.gz": "\x1f\x8b" });
	await copyScripts(f.exec, f.fetchFn, ["a.sh", "b.gz"], f.log);
	assert.deepEqual(f.fetched, ["./scripts/a.sh", "./scripts/b.gz"]);
	const text = f.calls.map((c) => c.cmd).join("\n");
	assert.match(text, /\/mnt\/host\/a\.sh/);
	assert.match(text, /\/mnt\/host\/b\.gz/);
	assert.deepEqual(f.logged, []);
});

test("android-init.sh runs with REPORT=0, its output in /tmp/init-report.txt", async () => {
	const f = setup();
	await startInit(f.exec, { wayland: true, dpi: 240, wait: 1800 });
	assert.equal(f.calls.length, 1);
	assert.match(f.calls[0].cmd, /^REPORT=0 ANDROID_WAYLAND=1 REDROID_DPI=240 \/mnt\/host\/android-init\.sh\b/);
	assert.match(f.calls[0].cmd, /> \/tmp\/init-report\.txt 2>&1$/);
});

test("a script the server does not have stops the boot, naming it", async () => {
	const f = setup({ "a.sh": "echo a\n" });
	await assert.rejects(copyScripts(f.exec, f.fetchFn, ["a.sh", "gone.sh"], f.log), /gone\.sh: HTTP 404/);
	assert.ok(!f.calls.some((c) => String(c.input).includes("404 Not Found")), "a 404 page is never written into the guest");
});
