import { test } from "node:test";
import assert from "node:assert/strict";
import { syncWhenHidden, keepData } from "../../web/storage.js";

/** A fake vm and window: what syncWhenHidden listens to, and the syncs it asks for. */
function setup(syncResult = Promise.resolve(true)) {
	const on = {}, onDoc = {};
	const document = { visibilityState: "visible", addEventListener: (type, fn) => { onDoc[type] = fn; } };
	const win = { document, addEventListener: (type, fn) => { on[type] = fn; } };
	let syncs = 0;
	const vm = { sync: () => { syncs++; return syncResult; } };
	const logged = [];
	syncWhenHidden(vm, win, (s) => logged.push(s));
	return { on, onDoc, document, logged, syncs: () => syncs };
}

test("hiding the page flushes the disks; showing it does not", () => {
	const f = setup();
	f.document.visibilityState = "visible";
	f.onDoc.visibilitychange();
	assert.equal(f.syncs(), 0);
	f.document.visibilityState = "hidden";
	f.onDoc.visibilitychange();
	assert.equal(f.syncs(), 1);
});

test("leaving the page flushes the disks", () => {
	const f = setup();
	f.on.pagehide();
	assert.equal(f.syncs(), 1);
});

test("a flush that does not finish in time is logged", async () => {
	const f = setup(Promise.resolve(false));
	f.on.pagehide();
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(f.logged, ["sync (pagehide): the disks did not confirm in time"]);
});

/** A fake navigator.storage: persisted() says `already`, persist() answers `granted`. */
const storage = (already, granted) => {
	const asked = [];
	return {
		asked,
		persisted: async () => { asked.push("persisted"); return already; },
		persist: async () => { asked.push("persist"); return granted; },
	};
};

test("after a boot the page asks the browser to keep /data, and says what it answered", async () => {
	const s = storage(false, true);
	assert.equal(await keepData(s), "kept");
	assert.deepEqual(s.asked, ["persisted", "persist"]);
	assert.equal(await keepData(storage(false, false)), "may be cleared");
});

test("a disk the browser already keeps is not asked for again", async () => {
	const s = storage(true, true);
	assert.equal(await keepData(s), "kept");
	assert.deepEqual(s.asked, ["persisted"]);
});
