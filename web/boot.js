// SPDX-License-Identifier: MIT
// From "kernel booted" to "Android's init is running": the bring-up scripts
// go into the guest's /mnt/host, then android-init.sh starts Android's init.
// The guest's exec and the page's fetch come in as arguments, so node can
// drive this with a fake vm.

/**
 * @typedef {{ exitCode: number, stdout?: string, stderr?: string }} ExecResult
 * @typedef {(cmd: string, opts?: { input?: string | Uint8Array, timeout?: number }) => Promise<ExecResult>} Exec
 */

/**
 * Copy the scripts (docker/ on the server, ./scripts/ on the page) into /mnt/host.
 * @param {Exec} exec
 * @param {(url: string) => Promise<any>} fetchFn
 * @param {string[]} names
 * @param {(line: string) => void} log
 */
export async function copyScripts(exec, fetchFn, names, log) {
	for (const name of names) {
		const res = await fetchFn(`./scripts/${name}`);
		if (!res.ok) throw new Error(`./scripts/${name}: HTTP ${res.status}`);
		const input = name.endsWith(".gz") ? new Uint8Array(await res.arrayBuffer()) : await res.text();
		const r = await exec(`mkdir -p /mnt/host && cat > /mnt/host/${name} && chmod 755 /mnt/host/${name}`, { input });
		if (r.exitCode !== 0) log(`copy ${name}: exit ${r.exitCode} ${r.stderr}`);
	}
}

/**
 * Run android-init.sh, its output in /tmp/init-report.txt.
 * @param {Exec} exec
 * @param {{ wayland: boolean, dpi: number, wait: number }} opts
 */
export function startInit(exec, { wayland, dpi, wait }) {
	return exec(`REPORT=0 ANDROID_WAYLAND=${wayland ? 1 : 0} REDROID_DPI=${dpi} /mnt/host/android-init.sh ${wait} > /tmp/init-report.txt 2>&1`);
}
