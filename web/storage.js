// SPDX-License-Identifier: MIT
// Keeping /data: the guest's disks are flushed when the page is hidden or
// left. The vm, the window and the log come in as arguments, so node can
// drive this with fakes.

/**
 * Ask the guest to flush its disks (vm.sync(): the SDK's sync IRQ) when the
 * page is hidden, which is the last event a phone's browser reliably sends
 * before it closes or discards the tab, and on pagehide.
 * @param {{ sync(opts?: { timeout?: number }): Promise<boolean> }} vm
 * @param {{ document: { visibilityState: string, addEventListener: Function }, addEventListener: Function }} win
 * @param {(line: string) => void} log
 */
export function syncWhenHidden(vm, win, log) {
	const sync = (why) => vm.sync().then(
		(done) => { if (!done) log(`sync (${why}): the disks did not confirm in time`); },
		(e) => log(`sync (${why}): ${e?.message || e}`));
	win.document.addEventListener("visibilitychange", () => {
		if (win.document.visibilityState === "hidden") sync("hidden");
	});
	win.addEventListener("pagehide", () => sync("pagehide"));
}
