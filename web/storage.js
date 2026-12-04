// SPDX-License-Identifier: MIT
// Keeping /data: the guest's disks are flushed when the page is hidden or
// left, and the browser is asked not to evict the site's storage. The vm,
// the window, the log and navigator.storage come in as arguments, so node
// can drive this with fakes.

import { errText } from "./boot.js";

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
		(e) => log(`sync (${why}): ${errText(e)}`));
	win.document.addEventListener("visibilitychange", () => {
		if (win.document.visibilityState === "hidden") sync("hidden");
	});
	win.addEventListener("pagehide", () => sync("pagehide"));
}

/**
 * Ask the browser to keep this site's storage (/data) through storage
 * pressure, unless it already does. Without it /data is "best-effort" and
 * the browser may evict it. Resolves with the words for the storage chip.
 * @param {{ persisted(): Promise<boolean>, persist(): Promise<boolean> }} storage navigator.storage
 */
export async function keepData(storage) {
	const kept = (await storage.persisted()) || (await storage.persist());
	return kept ? "kept" : "may be cleared";
}
