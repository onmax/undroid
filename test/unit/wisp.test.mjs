import { test } from "node:test";
import assert from "node:assert/strict";
import { wispSession } from "../../cloudflare/wisp.js";

const T_CONNECT = 1, T_DATA = 2, T_CLOSE = 4;
const R_NORMAL = 0x02, R_UNREACHABLE = 0x42, R_TIMEOUT = 0x43, R_THROTTLED = 0x49;
const tick = () => new Promise((r) => setImmediate(r));

function packet(type, id, payload = []) {
	const b = new Uint8Array(5 + payload.length);
	b[0] = type;
	new DataView(b.buffer).setUint32(1, id, true);
	b.set(payload, 5);
	return b;
}
const connectPacket = (id, host = "example.com", port = 443) =>
	packet(T_CONNECT, id, [1, port & 0xff, port >> 8, ...new TextEncoder().encode(host)]);

/** A socket shaped like Cloudflare's, whose dial the test settles. */
function dial() {
	const { promise: opened, resolve, reject } = Promise.withResolvers();
	const written = [];
	let source;
	const readable = new ReadableStream({ start(c) { source = c; } });
	const writable = new WritableStream({ write(chunk) { written.push([...chunk]); } });
	const socket = { opened, readable, writable, closed: 0, close() { socket.closed++; } };
	return { socket, written, open: resolve, fail: reject, push: (b) => source.enqueue(b), end: () => source.close() };
}

function session() {
	const sent = [];
	const listeners = {};
	const ws = {
		send(b) { sent.push([...b]); },
		close() {},
		addEventListener(type, fn) { listeners[type] = fn; },
	};
	const dials = [];
	wispSession(ws, () => {
		const d = dial();
		dials.push(d);
		return d.socket;
	});
	const guest = (b) => listeners.message({ data: b });
	const closes = (id) => sent.filter((p) => p[0] === T_CLOSE && new DataView(Uint8Array.from(p).buffer).getUint32(1, true) === id);
	return { sent, dials, guest, closes };
}

/** Unhandled rejections while the test runs: one ends the Node dev relay. */
function unhandled(t) {
	const seen = [];
	const listener = (e) => seen.push(e);
	process.on("unhandledRejection", listener);
	t.after(() => process.off("unhandledRejection", listener));
	return seen;
}

test("lifecycle: a dial that fails before any DATA sends one CLOSE and rejects nothing unhandled", async (t) => {
	const rejections = unhandled(t);
	const { dials, guest, closes } = session();
	guest(connectPacket(1));
	await tick();
	dials[0].fail(new Error("refused"));
	await tick();
	await tick();
	assert.deepEqual(closes(1), [[T_CLOSE, 1, 0, 0, 0, R_UNREACHABLE]]);
	assert.equal(dials[0].socket.closed, 1);
	assert.deepEqual(rejections, []);
});

test("lifecycle: a dial that fails with DATA queued sends one CLOSE and writes nothing", async (t) => {
	const rejections = unhandled(t);
	const { dials, guest, closes } = session();
	guest(connectPacket(1));
	guest(packet(T_DATA, 1, [1, 2, 3]));
	guest(packet(T_DATA, 1, [4]));
	await tick();
	dials[0].fail(new Error("refused"));
	await tick();
	await tick();
	assert.deepEqual(closes(1), [[T_CLOSE, 1, 0, 0, 0, R_UNREACHABLE]]);
	assert.deepEqual(dials[0].written, []);
	assert.equal(dials[0].socket.closed, 1);
	assert.deepEqual(rejections, []);
});

test("lifecycle: an open stream pipes both ways and closes once when the host does", async () => {
	const { sent, dials, guest, closes } = session();
	guest(connectPacket(7));
	guest(packet(T_DATA, 7, [1, 2, 3]));
	await tick();
	dials[0].open();
	await tick();
	assert.deepEqual(dials[0].written, [[1, 2, 3]]);
	dials[0].push(Uint8Array.of(9, 8));
	dials[0].end();
	await tick();
	assert.deepEqual(sent.find((p) => p[0] === T_DATA), [T_DATA, 7, 0, 0, 0, 9, 8]);
	assert.deepEqual(closes(7), [[T_CLOSE, 7, 0, 0, 0, R_NORMAL]]);
	assert.equal(dials[0].socket.closed, 1);
});

test("lifecycle: the guest's CLOSE releases the socket and gets no CLOSE back", async () => {
	const { dials, guest, closes } = session();
	guest(connectPacket(3));
	await tick();
	dials[0].open();
	guest(packet(T_CLOSE, 3, [R_NORMAL]));
	await tick();
	dials[0].end();
	await tick();
	assert.deepEqual(closes(3), []);
	assert.equal(dials[0].socket.closed, 1);
});

test("lifecycle: a dial still pending after 10 s closes once as timed out", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { dials, guest, closes } = session();
	guest(connectPacket(5));
	await tick();
	t.mock.timers.tick(10_000);
	await tick();
	assert.deepEqual(closes(5), [[T_CLOSE, 5, 0, 0, 0, R_TIMEOUT]]);
	assert.equal(dials[0].socket.closed, 1);
});

test("timers: no dial timer is left once the dial opens or fails", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
	const { dials, guest } = session();
	guest(connectPacket(1));
	guest(connectPacket(2));
	await tick();
	dials[0].open();
	dials[1].fail(new Error("refused"));
	await tick();
	// runAll moves the mocked clock to the last timer it ran, so 0 means none was pending
	t.mock.timers.runAll();
	assert.equal(Date.now(), 0);
});

test("limits: dials 24 streams at once and throttles the 25th", async () => {
	const { dials, guest, closes } = session();
	for (let id = 1; id <= 25; id++) guest(connectPacket(id));
	await tick();
	assert.equal(dials.length, 24);
	assert.deepEqual(closes(25), [[T_CLOSE, 25, 0, 0, 0, R_THROTTLED]]);
	assert.deepEqual(closes(24), []);
	for (const d of dials) { d.open(); d.end(); }
});
