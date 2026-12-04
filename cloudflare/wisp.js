// SPDX-License-Identifier: MIT
// Wisp v1 (https://github.com/MercuryWorkshop/wisp-protocol): the guest's TCP
// connections, multiplexed over one WebSocket. The Worker (worker.js) opens
// them with Cloudflare's connect(), the local servers with Node's net
// (scripts/wisp-node.mjs).
//
// Packet: type u8 | stream id u32 LE | payload.
//   CONNECT(1): stream type u8 (1 = TCP) | port u16 LE | host (UTF-8)
//   DATA(2): bytes; CONTINUE(3): buffer remaining u32 LE; CLOSE(4): reason u8
// The SDK resolves names to stand-in addresses and sends the name here, so
// DNS needs nothing more. UDP (stream type 2) is refused: Workers have no
// UDP sockets.
//
// Stream lifecycle: CONNECT dials at once; DATA queues behind the dial and is
// written in order once it opens; the host's bytes go back as DATA. A stream
// ends once, whoever ends it (failed or timed-out dial, host EOF or error, the
// guest's CLOSE, the WebSocket closing): one CLOSE with the reason, none when
// the guest closed it, and the socket released.
//
// Limits: no mail ports; no private, loopback or link-local addresses;
// MAX_STREAMS streams and a traffic cap per WebSocket. Cloudflare dials at
// most 6 sockets at a time per request and queues the rest until one opens,
// so the relay does not queue dials itself.

const T_CONNECT = 1, T_DATA = 2, T_CONTINUE = 3, T_CLOSE = 4;
const R_NORMAL = 0x02, R_NETWORK = 0x03, R_INVALID = 0x41, R_UNREACHABLE = 0x42, R_TIMEOUT = 0x43, R_BLOCKED = 0x48, R_THROTTLED = 0x49;
const S_TCP = 0x01;
/** Packets the client may send on a stream before it must wait for CONTINUE. */
const BUFFER = 128;
/** Largest DATA payload sent (the client accepts packets up to 64 KiB). */
const MAX_PAYLOAD = 65536 - 5;
/** Streams open at once per WebSocket, past the 6 dials Cloudflare runs at once: a page load's parallel connections. */
const MAX_STREAMS = 24;
/** Bytes either way per WebSocket before it is closed. */
const SESSION_BYTES = 128 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
/** Mail submission and relay: never through this relay. */
const BLOCKED_PORTS = new Set([25, 465, 587, 2525]);

function packet(type, id, payload) {
	const b = new Uint8Array(5 + (payload?.length ?? 0));
	b[0] = type;
	new DataView(b.buffer).setUint32(1, id, true);
	if (payload) b.set(payload, 5);
	return b;
}
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };

/** Addresses this relay must not reach: private, loopback, link-local, CGNAT, multicast, reserved. */
export function blockedHost(host) {
	const h = host.toLowerCase().replace(/^\[|\]$/g, "");
	if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
	const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
	if (m) {
		const [a, b] = [Number(m[1]), Number(m[2])];
		return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) ||
			(a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) ||
			(a === 198 && (b === 18 || b === 19));
	}
	if (h.includes(":")) return h === "::" || h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h) || h.startsWith("::ffff:");
	return false;
}

/**
 * Serves one Wisp session on `ws` (accepted; send, close and addEventListener
 * for message, close and error). `connect({ hostname, port })` opens a TCP
 * socket shaped like Cloudflare's: opened, readable, writable, close().
 */
export function wispSession(ws, connect) {
	const streams = new Map();
	let bytes = 0;
	let closed = false;
	const send = (b) => {
		if (closed) return;
		try { ws.send(b); } catch { closed = true; }
	};
	const count = (n) => {
		bytes += n;
		if (bytes > SESSION_BYTES && !closed) {
			for (const st of streams.values()) st.close(R_THROTTLED);
			closed = true;
			try { ws.close(1008, "traffic limit"); } catch {}
		}
	};

	send(packet(T_CONTINUE, 0, u32(BUFFER)));

	// Binary messages may come as an ArrayBuffer, a view or a Blob (reading a
	// Blob is asynchronous): a queue keeps them in order
	const bytesOf = (d) => d instanceof ArrayBuffer ? new Uint8Array(d)
		: ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
		: typeof d?.arrayBuffer === "function" ? d.arrayBuffer().then((b) => new Uint8Array(b)) : null;
	let inbox = Promise.resolve();
	ws.addEventListener("message", (ev) => {
		if (closed || typeof ev.data === "string") return;
		const got = bytesOf(ev.data);
		if (!got) return;
		inbox = inbox.then(() => got).then(handle).catch(() => {});
	});
	function handle(data) {
		if (closed || data.length < 5) return;
		const type = data[0];
		const id = new DataView(data.buffer, data.byteOffset).getUint32(1, true);
		if (type === T_CONNECT) open(id, data);
		else if (type === T_DATA) streams.get(id)?.write(data.subarray(5));
		else if (type === T_CLOSE) streams.get(id)?.close();
	}
	const end = () => {
		closed = true;
		for (const st of streams.values()) st.close();
	};
	ws.addEventListener("close", end);
	ws.addEventListener("error", end);

	function open(id, data) {
		if (data.length < 9 || streams.has(id)) return send(packet(T_CLOSE, id, Uint8Array.of(R_INVALID)));
		const kind = data[5];
		const port = data[6] | (data[7] << 8);
		const host = new TextDecoder().decode(data.subarray(8));
		if (kind !== S_TCP) return send(packet(T_CLOSE, id, Uint8Array.of(R_INVALID)));
		if (!host || port === 0 || BLOCKED_PORTS.has(port) || blockedHost(host)) return send(packet(T_CLOSE, id, Uint8Array.of(R_BLOCKED)));
		if (streams.size >= MAX_STREAMS) return send(packet(T_CLOSE, id, Uint8Array.of(R_THROTTLED)));
		let socket, writer, ready, timer;
		let written = 0, pending = 0;
		const st = {
			/** Ends the stream once: CLOSE with `reason` to the guest (none when the guest ended it), socket released. */
			close(reason) {
				if (streams.get(id) !== st) return;
				streams.delete(id);
				clearTimeout(timer);
				if (reason !== undefined) send(packet(T_CLOSE, id, Uint8Array.of(reason)));
				try { socket?.close(); } catch {}
			},
			/** page -> socket, in order once the dial opens; more credit after each quarter of the buffer */
			write(payload) {
				count(payload.length);
				pending++;
				ready = ready.then(async () => {
					if (streams.get(id) !== st) return;
					await writer.write(payload.slice());
					written++;
					pending--;
					if (written % (BUFFER / 4) === 0) send(packet(T_CONTINUE, id, u32(Math.max(0, BUFFER - pending))));
				}).catch(() => st.close(R_NETWORK));
			},
		};
		streams.set(id, st);
		try {
			socket = connect({ hostname: host, port }, { allowHalfOpen: false });
		} catch {
			return st.close(R_UNREACHABLE);
		}
		writer = socket.writable.getWriter();
		const timeout = new Promise((_, reject) => { timer = setTimeout(reject, CONNECT_TIMEOUT_MS, R_TIMEOUT); });
		// a failed dial closes the stream before any queued write runs
		ready = Promise.race([socket.opened, timeout]).then(
			() => {
				clearTimeout(timer);
				pipe().catch(() => st.close(R_NETWORK));
			},
			(e) => st.close(e === R_TIMEOUT ? R_TIMEOUT : R_UNREACHABLE),
		);
		// socket -> page
		async function pipe() {
			const reader = socket.readable.getReader();
			for (;;) {
				const { value, done } = await reader.read();
				if (done || streams.get(id) !== st) break;
				for (let off = 0; off < value.length; off += MAX_PAYLOAD) {
					const part = value.subarray(off, off + MAX_PAYLOAD);
					count(part.length);
					send(packet(T_DATA, id, part));
				}
			}
			st.close(R_NORMAL);
		}
	}
}
