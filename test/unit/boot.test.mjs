import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kernelAndData, fetchScripts, copyScripts, runInit, untilReady, bootProbeCmd, SCREEN_PROBE_CMD, errText } from "../../web/boot.js";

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

test("the kernel downloads while /data is being prepared, not after", async () => {
	const order = [];
	const { promise: kernelHeld, resolve: releaseKernel } = Promise.withResolvers();
	const fetchFn = async (url) => {
		order.push(`fetch ${url}`);
		await kernelHeld;
		return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([0, 0x61, 0x73, 0x6d]).buffer };
	};
	const both = kernelAndData(fetchFn, "./kernel.wasm", async () => {
		order.push("data disk");
		return { kind: "data" };
	});
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(order, ["fetch ./kernel.wasm", "data disk"]);
	releaseKernel(undefined);
	const [kernel, data] = await both;
	assert.deepEqual([...kernel], [0, 0x61, 0x73, 0x6d]);
	assert.deepEqual(data, { kind: "data" });
});

test("a kernel the server does not have stops the boot, naming it", async () => {
	const fetchFn = async () => ({ ok: false, status: 404 });
	await assert.rejects(kernelAndData(fetchFn, "./kernel.wasm", async () => ({})), /\.\/kernel\.wasm: HTTP 404/);
});

// The SDK's modules are found only once android.js has loaded, unless the page preloads them
test("index.html preloads the SDK's modules", () => {
	const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
	const preloaded = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]);
	const sdk = new URL("../../node_modules/unkernel/dist/", import.meta.url);
	const imports = [...readFileSync(new URL("web.mjs", sdk), "utf8").matchAll(/^import .* from "\.\/([^"]+)";?$/gm)].map((m) => `./sdk/${m[1]}`);
	assert.ok(imports.length > 0);
	for (const want of ["./sdk/web.mjs", ...imports]) assert.ok(preloaded.includes(want), `${want} is not preloaded`);
});

test("an app dropped before Android is ready says so at once, then waits", async () => {
	const { promise, resolve } = Promise.withResolvers();
	const ready = /** @type {Promise<void> & { done?: boolean }} */ (promise);
	let said = 0, waited = false;
	const wait = untilReady(ready, () => said++).then(() => { waited = true; });
	assert.equal(said, 1, "the message is shown before any timer runs");
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(waited, false);
	ready.done = true;
	resolve(undefined);
	await wait;
	assert.equal(said, 1);
});

test("an app dropped once Android is ready goes ahead without a message", async () => {
	const ready = Object.assign(Promise.resolve(), { done: true });
	let said = 0;
	await untilReady(ready, () => said++);
	assert.equal(said, 0);
});

// The probes run in Alpine with /mnt/host's android-ns.sh; here a stand-in
// android-ns.sh and getprop/cmd stubs let sh run them
function probeIn(t, cmd, { ipid }) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-probe-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const stub = join(dir, "ch");
	writeFileSync(stub, `#!/bin/sh\necho "[sys.boot_completed]: [ns $*]"\n`, { mode: 0o755 });
	writeFileSync(join(dir, "android-ns.sh"), `IPID=${ipid}\nCH="${stub} $IPID"\n`);
	return spawnSync("sh", ["-c", `${cmd.replaceAll("/mnt/host", dir)} | cat; true`], { encoding: "utf8" });
}

test("the boot probe takes Android's init from android-ns.sh and says NOINIT without one", (t) => {
	const cmd = bootProbeCmd(1);
	assert.doesNotMatch(cmd, /second_stage|nsenter/);
	const r = probeIn(t, cmd, { ipid: "" });
	assert.deepEqual([r.status, r.stdout], [0, "NOINIT\n"]);
});

test("the boot probe enters Android's namespaces through CH", (t) => {
	const r = probeIn(t, bootProbeCmd(1), { ipid: "7" });
	assert.match(r.stdout, /ns 7 \/system\/bin\/getprop/);
});

test("the screen probe enters Android's namespaces through CH", (t) => {
	assert.doesNotMatch(SCREEN_PROBE_CMD, /second_stage|nsenter/);
	const r = probeIn(t, SCREEN_PROBE_CMD, { ipid: "7" });
	assert.match(r.stdout, /ns 7 \/system\/bin\/cmd window/);
});

test("errText gives an Error's message and anything else as text", () => {
	assert.equal(errText(new Error("no disk")), "no disk");
	assert.equal(errText(new TypeError("")), "");
	assert.equal(errText("plain"), "plain");
	assert.equal(errText({ code: 5 }), "[object Object]");
	assert.equal(errText(undefined), "undefined");
});
