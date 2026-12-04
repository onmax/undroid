// SPDX-License-Identifier: MIT
// The page's boot: the downloads before the kernel starts, then from
// "kernel booted" to "Android's init is running": the bring-up scripts go
// into the guest's /mnt/host, then android-init.sh starts Android's init.
// The guest's exec and the page's fetch come in as arguments, so node can
// drive this with a fake vm.

/**
 * @typedef {{ exitCode: number, stdout?: string, stderr?: string }} ExecResult
 * @typedef {(cmd: string, opts?: { input?: string | Uint8Array, timeout?: number }) => Promise<ExecResult>} Exec
 * @typedef {{ name: string, bytes: Uint8Array }} GuestFile
 */

/**
 * The kernel's bytes and the /data disk, downloaded at the same time (a new
 * disk's template alone is 36 MB). createKernel takes the kernel as bytes and
 * still unpacks it and derives its SMP build itself.
 * @template D
 * @param {(url: string) => Promise<any>} fetchFn
 * @param {string} kernelUrl
 * @param {() => Promise<D>} dataDisk
 * @returns {Promise<[Uint8Array, D]>}
 */
export function kernelAndData(fetchFn, kernelUrl, dataDisk) {
	const kernel = fetchFn(kernelUrl).then(async (res) => {
		if (!res.ok) throw new Error(`${kernelUrl}: HTTP ${res.status}`);
		return new Uint8Array(await res.arrayBuffer());
	});
	return Promise.all([kernel, dataDisk()]);
}

/**
 * Fetch the scripts (docker/ on the server, ./scripts/ on the page), all at once.
 * @param {(url: string) => Promise<any>} fetchFn
 * @param {string[]} names
 * @returns {Promise<GuestFile[]>}
 */
export function fetchScripts(fetchFn, names) {
	return Promise.all(names.map(async (name) => {
		const res = await fetchFn(`./scripts/${name}`);
		if (!res.ok) throw new Error(`./scripts/${name}: HTTP ${res.status}`);
		return { name, bytes: new Uint8Array(await res.arrayBuffer()) };
	}));
}

/**
 * A tar archive (ustar) of `files`, each 0755: what busybox tar extracts.
 * @param {GuestFile[]} files
 */
export function tar(files) {
	const blocks = (n) => Math.ceil(n / 512) * 512;
	const out = new Uint8Array(files.reduce((n, f) => n + 512 + blocks(f.bytes.length), 1024));
	let off = 0;
	for (const { name, bytes } of files) {
		const h = out.subarray(off, off + 512);
		// Every field is ASCII (the names too)
		const put = (at, text) => { for (let i = 0; i < text.length; i++) h[at + i] = text.charCodeAt(i); };
		put(0, name);
		put(100, "0000755\0");
		put(108, "0000000\0");
		put(116, "0000000\0");
		put(124, `${bytes.length.toString(8).padStart(11, "0")}\0`);
		put(136, "00000000000\0");
		put(148, "        ");
		put(156, "0");
		put(257, "ustar\x0000");
		put(148, `${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0")}\0 `);
		out.set(bytes, off + 512);
		off += 512 + blocks(bytes.length);
	}
	return out;
}

/**
 * Copy `files` into /mnt/host with one exec.
 * @param {Exec} exec
 * @param {GuestFile[]} files
 */
export async function copyScripts(exec, files) {
	const r = await exec("mkdir -p /mnt/host && tar -x -C /mnt/host", { input: tar(files) });
	if (r.exitCode !== 0) throw new Error(`copying the scripts into the guest: exit ${r.exitCode} ${r.stderr}`);
}

/**
 * Run android-init.sh, its output in /tmp/init-report.txt. With REPORT=0 it
 * does not end while Android's init runs, so any end is a failure: resolves
 * with the line that says why (the script's own last line when it has one).
 * @param {Exec} exec
 * @param {{ wayland: boolean, dpi: number }} opts
 */
export async function runInit(exec, { wayland, dpi }) {
	const r = await exec(`REPORT=0 ANDROID_WAYLAND=${wayland ? 1 : 0} REDROID_DPI=${dpi} /mnt/host/android-init.sh > /tmp/init-report.txt 2>&1; ` +
		"rc=$?; tail -n 1 /tmp/init-report.txt; exit $rc");
	const last = String(r.stdout || "").trim().split("\n").pop();
	return last.startsWith("android-init.sh: ") ? last : `android-init.sh ended (exit ${r.exitCode})${last ? `: ${last}` : ""}`;
}

/**
 * Wait until Android has booted (`ready`, whose `done` is set once it has),
 * calling `waiting` at once when it has not yet.
 * @param {Promise<void> & { done?: boolean }} ready
 * @param {() => void} waiting
 */
export async function untilReady(ready, waiting) {
	if (ready.done) return;
	waiting();
	await ready;
}

/**
 * The shell command the page polls with: waits up to `seconds` for
 * sys.boot_completed, then prints the properties that say how far Android
 * got. NOINIT when Android's init is not running yet.
 * @param {number} seconds
 */
export function bootProbeCmd(seconds) {
	return ". /mnt/host/android-ns.sh; " +
		"if [ -z \"$IPID\" ]; then echo NOINIT; exit 0; fi; " +
		"P=\"timeout 8 $CH /system/bin/getprop\"; " +
		`end=$(($(cut -d. -f1 /proc/uptime) + ${seconds})); ` +
		`while [ "$(cut -d. -f1 /proc/uptime)" -lt "$end" ] && [ "$($P sys.boot_completed)" != 1 ]; do sleep 1; done; ` +
		"$P | grep -E '^\\[(sys\\.boot_completed|init\\.svc\\.(zygote|system_server|surfaceflinger|bootanim))\\]:'";
}

/** The shell command that asks Android's window manager for its size and density. */
export const SCREEN_PROBE_CMD = ". /mnt/host/android-ns.sh; W=\"timeout 8 $CH /system/bin/cmd window\"; $W size; $W density";

/** An error's message for the log; what was thrown when it is not an Error. */
export const errText = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));
