import { test } from "node:test";
import assert from "node:assert/strict";
import { wispSession } from "../../cloudflare/wisp.js";

const T_CONNECT = 1, T_DATA = 2, T_CLOSE = 4;
const R_THROTTLED = 0x49;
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

test("limits: dials 24 streams at once and throttles the 25th", async () => {
	const { dials, guest, closes } = session();
	for (let id = 1; id <= 25; id++) guest(connectPacket(id));
	await tick();
	assert.equal(dials.length, 24);
	assert.deepEqual(closes(25), [[T_CLOSE, 25, 0, 0, 0, R_THROTTLED]]);
	assert.deepEqual(closes(24), []);
	for (const d of dials) { d.open(); d.end(); }
});
