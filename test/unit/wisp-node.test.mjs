import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer as httpServer } from "node:http";
import { createServer as tcpServer } from "node:net";
import { once } from "node:events";
import { attachWisp, nodeConnect } from "../../scripts/wisp-node.mjs";

const T_CONNECT = 1, T_CONTINUE = 3, T_CLOSE = 4;
const R_BLOCKED = 0x48;

async function relay(t) {
	const server = httpServer((_, res) => res.end());
	attachWisp(server);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
	return `127.0.0.1:${port}`;
}

function open(t, url, origin) {
	return new Promise((resolve) => {
		const ws = new WebSocket(url, { headers: { Origin: origin } });
		ws.binaryType = "arraybuffer";
		t.after(() => ws.close());
		const got = [];
		ws.addEventListener("message", (e) => got.push(new Uint8Array(e.data)));
		ws.addEventListener("open", () => resolve({ ws, got, ok: true }));
		ws.addEventListener("error", () => resolve({ ws, got, ok: false }));
	});
}

const until = async (check) => {
	for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("relay: opens for the page's own origin and starts with CONTINUE", async (t) => {
	const host = await relay(t);
	const { got, ok } = await open(t, `ws://${host}/wisp/`, `http://${host}`);
	assert.ok(ok);
	await until(() => got.length > 0);
	assert.deepEqual([...got[0]], [T_CONTINUE, 0, 0, 0, 0, 128, 0, 0, 0]);
});

test("relay: refuses other origins and other paths", async (t) => {
	const host = await relay(t);
	assert.equal((await open(t, `ws://${host}/wisp/`, "https://evil.test")).ok, false);
	assert.equal((await open(t, `ws://${host}/other/`, `http://${host}`)).ok, false);
});

test("relay: blocks a CONNECT to loopback", async (t) => {
	const host = await relay(t);
	const { ws, got } = await open(t, `ws://${host}/wisp/`, `http://${host}`);
	const host8 = new TextEncoder().encode("127.0.0.1");
	ws.send(Uint8Array.of(T_CONNECT, 9, 0, 0, 0, 1, 80, 0, ...host8));
	await until(() => got.some((p) => p[0] === T_CLOSE));
	assert.deepEqual([...got.find((p) => p[0] === T_CLOSE)], [T_CLOSE, 9, 0, 0, 0, R_BLOCKED]);
});

test("nodeConnect: refuses blocked addresses, also when DNS returns one", async (t) => {
	const listener = tcpServer((s) => s.end());
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	t.after(() => listener.close());
	const { port } = /** @type {import("node:net").AddressInfo} */ (listener.address());
	for (const hostname of ["127.0.0.1", "localhost."]) {
		const socket = nodeConnect({ hostname, port });
		t.after(() => socket.close());
		await assert.rejects(socket.opened, /blocked address/, hostname);
	}
});
