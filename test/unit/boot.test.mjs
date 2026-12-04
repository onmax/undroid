import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchScripts, copyScripts, runInit } from "../../web/boot.js";

// The guest extracts with Alpine's busybox tar
const busybox = spawnSync("busybox", ["true"]).error ? undefined : "busybox";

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
	const fetchFn = async (url) => {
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
	return { calls, exec, fetchFn };
}

test("all the scripts go into /mnt/host with one exec, each as served and executable", { skip: busybox ? false : "busybox is not installed" }, async (t) => {
	const files = { "a.sh": "#!/bin/sh\necho a\n", "b.gz": "\x1f\x8b\x08" + "x".repeat(700), "empty.sh": "" };
	const f = setup(files);
	await copyScripts(f.exec, await fetchScripts(f.fetchFn, Object.keys(files)));
	assert.equal(f.calls.length, 1);
	assert.match(f.calls[0].cmd, /^mkdir -p \/mnt\/host && tar -x -C \/mnt\/host$/);
	const dir = mkdtempSync(join(tmpdir(), "undroid-boot-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const r = spawnSync("busybox", ["tar", "-x", "-C", dir], { input: f.calls[0].input });
	assert.equal(r.status, 0, String(r.stderr));
	for (const [name, body] of Object.entries(files)) {
		assert.deepEqual(readFileSync(join(dir, name)), Buffer.from(new TextEncoder().encode(body)), name);
		assert.equal(statSync(join(dir, name)).mode & 0o111, 0o111, `${name} is executable`);
	}
});

test("the scripts are fetched all at once", async () => {
	const f = setup({ "a.sh": "a", "b.sh": "b", "c.sh": "c" });
	const slow = (url) => new Promise((r) => setTimeout(r, 20)).then(() => f.fetchFn(url));
	let inFlight = 0, most = 0;
	await fetchScripts(async (url) => {
		most = Math.max(most, ++inFlight);
		try { return await slow(url); } finally { inFlight--; }
	}, ["a.sh", "b.sh", "c.sh"]);
	assert.equal(most, 3);
});

test("android-init.sh runs with REPORT=0, its output in /tmp/init-report.txt", async () => {
	const f = setup();
	await runInit(f.exec, { wayland: true, dpi: 240 });
	assert.equal(f.calls.length, 1);
	assert.match(f.calls[0].cmd, /^REPORT=0 ANDROID_WAYLAND=1 REDROID_DPI=240 \/mnt\/host\/android-init\.sh > \/tmp\/init-report\.txt 2>&1;/);
});

/** A guest whose android-init.sh ends with `result`, as the exec reports it. */
const endsWith = (result) => async () => ({ stderr: "", ...result });

test("when android-init.sh ends, the page gets its last line", async () => {
	const line = "android-init.sh: no Android init at /android/system/bin/init (is system.img attached?)";
	assert.equal(await runInit(endsWith({ exitCode: 1, stdout: `${line}\n` }), { wayland: false, dpi: 240 }), line);
	assert.equal(await runInit(endsWith({ exitCode: 1, stdout: "=== init stdout/stderr:\nsh: exec: line 4: /system/bin/init: not found\nandroid-init.sh: Android's init exited (status 127)\n" }), { wayland: false, dpi: 240 }),
		"android-init.sh: Android's init exited (status 127)");
});

test("an end without the script's own line still says how it ended", async () => {
	assert.equal(await runInit(endsWith({ exitCode: 137, stdout: "" }), { wayland: false, dpi: 240 }), "android-init.sh ended (exit 137)");
	assert.equal(await runInit(endsWith({ exitCode: 127, stdout: "sh: /mnt/host/android-init.sh: not found\n" }), { wayland: false, dpi: 240 }),
		"android-init.sh ended (exit 127): sh: /mnt/host/android-init.sh: not found");
});

test("a script the server does not have stops the boot, naming it", async () => {
	const f = setup({ "a.sh": "echo a\n" });
	await assert.rejects(fetchScripts(f.fetchFn, ["a.sh", "gone.sh"]), /gone\.sh: HTTP 404/);
});
