// SPDX-License-Identifier: MIT
// Android 16 (redroid, with microG) on unkernel in the browser, with GPU
// rendering: the Android SMP kernel, Alpine as the host userland that starts
// Android's init (android-init.sh), the system image, redroid's vendor image
// (Mesa, gralloc.gbm, its composer and redroid-scanout) and a data disk, all
// read with Range requests; GL on the page's WebGL2 (virgl) and a virtio-gpu
// with 3D, whose scanout (what Android's composer shows) is painted into the
// canvas.
//
// Query: cpus= (2 or 4, default 4), mem= (MiB, 1024 or 2048, default
// 1024 on a device with 4 GB or less, else 2048),
// idle=1 (draw the page, do not boot), net=0 (no relay; default on), screen=
// (a preset id from SCREEN_PRESETS in screen.js, default 360x640, or any
// portrait WxH@DPI in pixels), px=exact (a preset's real pixels and density;
// default scaled, 540 px wide),
// sound=0 (no sound card), wayland=0, data=idb and nettest= (tests), and autotap= and installapk=
// (tests, on a local dev server started with UNDROID_TEST_HOOKS=1).
import { downloadApk, mountFdroid } from "./fdroid.js";
import { watchRelayNotice } from "./relay-notice.js";
import { checkSupport, createAudioOut, createKernel, domCodeToLinux, BTN_LEFT, opfsAvailable, dataDiskInfo, encodeKwsparse, resetDataDisk, gzipBlob, importDataDisk } from "./sdk/web.mjs";
import { screenChoice, describeScreenProbe, PX_DEFAULT } from "./screen.js";
import { keepSettings } from "./settings.js";
import { defaultMemory } from "./memory.js";
import { createTouchScreen } from "./touch.js";
import { createKeyboard, KEY_CAPSLOCK } from "./keyboard.js";
import { fetchGuestFiles } from "./guest-files.js";
import { syncWhenHidden } from "./disk-sync.js";
import { isolationFailure, keepStorage, supportFailure, webgl2Renderer } from "./support.js";
import { createReadiness } from "./agent/readiness.js";
import { userReady } from "./agent/guest.js";
import { AgentError, createGate, createJobs, createQueue, createRegistry } from "./agent/core.js";
import { ENABLED_KEY, agentToolsEnabled, callSummary, exposeWindow, registerWebMcp, webMcpAvailable } from "./agent/adapters.js";
import { defineTools, VERSION } from "./agent/tools.js";
import { capture } from "./agent/screenshot.js";
import { peekPending, clearPending, runReset, isUntrusted, markUntrusted, clearUntrusted, checkWebView, scopedStorage } from "./agent/lifecycle.js";
import { openStore } from "./agent/checkpoint-store.js";
import { readHeader } from "./agent/checkpoint-file.js";
import { createInstaller } from "./agent/install.js";
import { mountAgentUi } from "./agent/ui.js";
import { createCameraSwitch } from "./camera/switch.js";
import { createImageSource } from "./camera/image.js";
import { mountCameraUi } from "./camera/ui.js";
import { createSceneSource } from "./camera/scene.js";
import { convertFrame } from "./camera/convert.js";
import { createTrackGrabber, createWebcamSource } from "./camera/webcam.js";
import { createComputerLink } from "./computer/link.js";
import { localNetworkPermission, mountComputerUi } from "./computer/ui.js";
import { beforeCutoff, cachedPieces, callOutcome, createPhaseClock, createRelayWatch, createToolTally, createTracker, healthProps, imageCacheProps, probeGpuClass, sendWithin } from "./session-facts.js";

const androidTv = document.documentElement.hasAttribute("data-android-tv");
const q = new URLSearchParams(location.search);
const screenSize = screenChoice(q, androidTv);
const servedLocally = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
async function testHookParam(name) {
	const value = servedLocally ? q.get(name) : null;
	if (!value) return "";
	const on = await fetch("/test-hooks", { method: "HEAD" }).then((r) => r.status === 204, () => false);
	return on ? value : "";
}
const t0 = performance.now();
const secs = () => ((performance.now() - t0) / 1000).toFixed(1);
const readiness = createReadiness();
const analytics = createTracker({ client: () => window.posthog, context: () => ({ emulator_phase: readiness.phase }) });
const bootClock = createPhaseClock(() => performance.now());
const trackPhase = () => {
	bootClock.mark(readiness.phase);
	analytics.register({ emulator_phase: readiness.phase });
};
readiness.onChange(trackPhase);
trackPhase();
if (q.get("idle") === "1") readiness.set("idle");
const relayWatch = createRelayWatch();
const toolTally = createToolTally();
const BEACON = { transport: "sendBeacon", send_instantly: true };
const TOOL_REPORT_MS = 5 * 60_000;
const reportTools = (options = undefined) => {
	for (const row of toolTally.flush()) analytics.capture("agent_tool_calls", row, options);
};
setInterval(reportTools, TOOL_REPORT_MS);
addEventListener("pagehide", () => reportTools(BEACON));
const roundTenths = (n) => Math.round(n * 10) / 10;

function log(s) {
	const line = `[android ${secs()}s] ${s}`;
	const el = document.getElementById("log");
	el.append(line + "\n");
	el.scrollTop = el.scrollHeight;
}
/**
 * The page around the screen: the boot screen (stage, progress, elapsed
 * time) until Android is ready, error screens, the status chips.
 */
const ui = (() => {
	const $ = (id) => document.getElementById(id);
	const boot = $("boot");
	const stage = $("boot-stage"), note = $("boot-note");
	let pct = 0, settle = null, timer = 0, since = t0, hideTimer = 0;
	const setStageLabel = (text) => {
		if (stage.textContent !== text) stage.textContent = text;
	};
	const tick = () => {
		const s = (performance.now() - since) / 1000;
		if (settle) pct = Math.max(pct, settle.from + (settle.to - settle.from) * (1 - Math.exp(-(s - settle.at) / 14)));
		$("boot-bar").style.transform = `translateX(${(pct - 100).toFixed(1)}%)`;
		$("boot-time").textContent = `${Math.floor(s)}s`;
		if (s > 120 && note.hidden && !boot.hidden) note.hidden = false;
	};
	timer = setInterval(tick, 250);
	return {
		/** A boot stage; `to`: creep toward this percentage while it lasts. */
		stage(text, at, to = at) {
			setStageLabel(text);
			pct = Math.max(pct, at);
			settle = to > at ? { from: at, to, at: (performance.now() - since) / 1000 } : null;
			tick();
		},
		detail: setStageLabel,
		ready() {
			if (boot.hidden) return;
			pct = 100;
			tick();
			clearInterval(timer);
			document.documentElement.classList.add("settled");
			boot.classList.add("fading");
			hideTimer = setTimeout(() => { boot.hidden = true; }, 650);
			if (document.activeElement === document.body) $("screen-box").focus({ preventScroll: true });
		},
		restarting(text) {
			clearTimeout(hideTimer);
			clearInterval(timer);
			pct = 0;
			settle = null;
			note.hidden = true;
			since = performance.now();
			document.documentElement.classList.remove("settled");
			boot.classList.remove("fading");
			boot.hidden = false;
			setStageLabel(text);
			timer = setInterval(tick, 250);
			tick();
		},
		error(title, text) {
			analytics.capture("emulator_error_shown", { title });
			analytics.log("error", "emulator error shown", { title });
			readiness.set("error", `${title}: ${text}`);
			clearInterval(timer);
			document.documentElement.classList.add("settled");
			boot.hidden = true;
			$("error-title").textContent = title;
			$("error-text").textContent = text;
			$("error").hidden = false;
		},
		chip(id, html, on = false) {
			const el = $(id);
			el.innerHTML = html;
			el.classList.toggle("on", on);
		},
	};
})();

if (/iPhone|iPad|iPod/.test(navigator.userAgent) && !document.documentElement.classList.contains("phone")) {
	const hint = document.getElementById("pwa-hint");
	if (hint) hint.hidden = false;
}

addEventListener("error", (e) => log(`error: ${e.message}`));
addEventListener("unhandledrejection", (e) => log(`error: ${e.reason?.stack || e.reason}`));

const SCRIPTS = ["android-chroot.sh", "android-init.sh", "android-boot.sh", "android-hwc.sh", "android-gfx.sh", "android-vintf.sh", "android-crash.sh",
	"android-net.sh", "android-timeline.sh", "android-install.sh", "android-verify-watch.sh", "android-webview.sh", "android-fdroid-home.sh", "android-kernel-config.gz",
	"install-webview.apk.gz", "audio.primary.undroid.so.gz"];
// kwinput.touch=1: the tablet is a touchscreen (BTN_TOUCH, INPUT_PROP_DIRECT)
const CMDLINE = "console=hvc0 rdinit=/init kw.user=root printk.devkmsg=on log_buf_len=16M " +
	"selinux_permissive kwinput.touch=1" + (androidTv ?
	" androidboot.hardware=redroid androidboot.use_memfd=1 androidboot.redroid_gpu_mode=host" +
	" androidboot.redroid_width=1280 androidboot.redroid_height=720 androidboot.redroid_dpi=160" +
	" androidboot.use_redroid_stream=1 androidboot.redroid_gpu_node=/dev/dri/card0" : "");

// Esc is Android's Back key (Generic.kl: 158); Android draws its own
// navigation bar
const KEY_BACK = 158;

/** Pointer on the canvas -> the touchscreen; keys -> the keyboard. */
function wireInput(vm, canvas, keyboard) {
	const ev = () => vm.evdev;
	const at = (e) => {
		const r = canvas.getBoundingClientRect();
		return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
	};
	const pointer = (e) => {
		const [x, y] = at(e);
		return { id: e.pointerId, button: e.button, buttons: e.buttons, x, y };
	};
	const press = (code) => {
		ev()?.key(code, true);
		ev()?.key(code, false);
	};
	const touch = createTouchScreen({
		moveTo: (x, y) => ev()?.moveTo(x, y),
		finger: (down) => ev()?.tabletButton(BTN_LEFT, down),
		back: () => press(KEY_BACK),
	});
	const onOverlay = (e) => e.target instanceof Element && e.target.closest("button, #relay-notice") !== null;
	canvas.addEventListener("pointerdown", (e) => {
		if (onOverlay(e)) return;
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		if (touch.down(pointer(e))) canvas.setPointerCapture(e.pointerId);
		e.preventDefault();
	});
	canvas.addEventListener("pointermove", (e) => touch.move(pointer(e)));
	canvas.addEventListener("pointerup", (e) => touch.up(pointer(e)));
	canvas.addEventListener("pointercancel", (e) => touch.lift(e.pointerId));
	canvas.addEventListener("lostpointercapture", (e) => touch.lift(e.pointerId));
	canvas.addEventListener("contextmenu", (e) => {
		if (!onOverlay(e)) e.preventDefault();
	});
	canvas.addEventListener("wheel", (e) => {
		ev()?.tabletWheel(e.deltaY < 0 ? 1 : -1);
		e.preventDefault();
	}, { passive: false });
	document.addEventListener("visibilitychange", () => {
		if (document.hidden) touch.lift();
	});
	const keys = androidTv ? { Escape: KEY_BACK, Home: 172 } : { Escape: KEY_BACK };
	const keyCode = (code) => keys[code] ?? domCodeToLinux(code);
	if (androidTv) {
		const buttons = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll("#remote button[data-key]"));
		readiness.onChange(() => {
			for (const button of buttons) button.disabled = readiness.phase !== "ready";
		});
		for (const button of buttons) {
			const code = keyCode(button.dataset.key);
			button.addEventListener("click", () => {
				press(code);
				canvas.focus({ preventScroll: true });
			});
		}
	}
	const devtoolsKeys = ["KeyI", "KeyJ", "KeyC", "KeyK"];
	const browserShortcut = (e) => e.metaKey || e.code === "F12" || (e.ctrlKey && e.shiftKey && devtoolsKeys.includes(e.code));
	const held = new Set();
	const typesInPage = (e) =>
		document.querySelector("dialog[open]") !== null ||
		(e.target instanceof Element && e.target.closest("input, select, textarea, button, a[href], summary, [contenteditable]:not([contenteditable=false])") !== null);
	for (const [type, isDown] of /** @type {const} */ ([["keydown", true], ["keyup", false]])) {
		addEventListener(type, (e) => {
			if (isDown && (typesInPage(e) || (!phoneMode && e.code === "Tab"))) return;
			const code = keyCode(e.code);
			if (code === undefined) return;
			if (code !== KEY_CAPSLOCK) {
				if (isDown ? browserShortcut(e) : !held.has(code)) return;
				if (isDown) held.add(code);
				else held.delete(code);
			}
			const input = ev();
			if (input) keyboard.send(input, code, isDown, e.getModifierState("CapsLock"));
			e.preventDefault();
		});
	}
	addEventListener("blur", () => {
		touch.lift();
		for (const code of held) ev()?.key(code, false);
		held.clear();
	});
}

/**
 * APK install: drop .apk files on the page (or pick them with the button).
 * Each is copied into Android's /data/local/tmp in pieces and installed with
 * its package manager (android-install.sh); the result shows on the screen.
 */
/** The status line over the screen; `tag` prefixes the copy in the log. */
const toast = (() => {
	let hideTimer = 0;
	return (msg, sticky = false, tag = "page") => {
		const status = document.getElementById("apk-status");
		if (status) {
			status.textContent = msg;
			status.classList.add("on");
			clearTimeout(hideTimer);
			if (!sticky) hideTimer = setTimeout(() => status.classList.remove("on"), 6000);
		}
		log(`${tag}: ${msg}`);
	};
})();

function wireApkInstall(installer) {
	const drop = document.getElementById("drop");
	const picks = ["apk-pick", "apk-fab"].map((id) => document.getElementById(id)).filter(Boolean);
	const input = /** @type {HTMLInputElement} */ (document.getElementById("apk-file"));
	// .apk, or a bundle of a base APK and its splits: .apkm (APKMirror),
	// .xapk (APKPure), .apks (SAI, bundletool)
	const enqueue = (files) => {
		for (const f of files) installer.installQueued(f);
	};

	// Drops anywhere on the page (the browser would otherwise open the file)
	const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
	let depth = 0;
	addEventListener("dragenter", (e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		depth++;
		drop.classList.add("on");
	});
	addEventListener("dragover", (e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = "copy";
	});
	addEventListener("dragleave", (e) => {
		if (!hasFiles(e)) return;
		if (--depth <= 0) { depth = 0; drop.classList.remove("on"); }
	});
	addEventListener("drop", (e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		depth = 0;
		drop.classList.remove("on");
		enqueue(e.dataTransfer.files);
	});
	// The button: a click on it is not a touch on Android's screen
	for (const pick of picks) {
		for (const type of ["pointerdown", "pointerup", "click"]) pick.addEventListener(type, (e) => e.stopPropagation());
		pick.addEventListener("click", () => input.click());
	}
	input.addEventListener("change", () => {
		enqueue(input.files);
		input.value = "";
	});
	return enqueue;
}

/**
 * WebView is not in the system image (it is ~170 MiB). A tiny "Install
 * WebView" app is; tapping it downloads the APK through the service worker
 * and installs it as com.android.webview.
 */
async function downloadWebviewApk(onProgress) {
	const m = await fetch("/img/webview.json", { cache: "no-cache" }).then((r) => {
		if (!r.ok) throw new Error(`webview.json: HTTP ${r.status}`);
		return r.json();
	});
	const out = new Uint8Array(m.size);
	const CHUNK = 8 << 20;
	for (let off = 0; off < m.size; off += CHUNK) {
		const end = Math.min(off + CHUNK, m.size) - 1;
		onProgress?.(off, m.size);
		const r = await fetch("/img/webview.img", { headers: { Range: `bytes=${off}-${end}` } });
		if (!r.ok) throw new Error(`webview: HTTP ${r.status}`);
		const piece = new Uint8Array(await r.arrayBuffer());
		out.set(piece, off);
	}
	onProgress?.(m.size, m.size);
	return new File([out], "webview.apk");
}

function wireOnDemandWebView(exec, readiness, installer, gate) {
	let busy = false, timer = 0;
	const status = async () => {
		const r = await exec("/mnt/host/android-webview.sh status").catch(() => null);
		return r?.exitCode === 0 ? String(r.stdout || "").trim().split("\n").pop() : "";
	};
	const tick = async () => {
		if (busy) return;
		const st = await status();
		if (st === "ready") {
			clearInterval(timer);
			await gate.admit(() => exec("/mnt/host/android-webview.sh enable")).catch(() => {});
			return;
		}
		if (st !== "request") return;
		busy = true;
		const say = (msg, sticky = false) => toast(msg, sticky, "apk");
		try {
			await gate.admit(() => exec("/mnt/host/android-webview.sh home")).catch(() => {});
			say("Downloading WebView…", true);
			const file = await downloadWebviewApk((n, d) => {
				say(`Downloading WebView: ${Math.min(100, Math.round((n / d) * 100))}% of ${(d / 1048576).toFixed(0)} MB`, true);
			});
			const installed = await installer.installQueued(file, { webview: true });
			if (!installed.ok) return;
			const after = await gate.admit(() => exec("/mnt/host/android-webview.sh enable")).catch(() => null);
			log(`webview: ${String(after?.stdout || "").trim().slice(0, 400)}`);
			say("WebView is installed");
		} catch (e) {
			say(`WebView: ${e?.message || e}`);
		} finally {
			busy = false;
		}
	};
	readiness.untilReady().then(async () => {
		if (!["idle", "request"].includes(await status())) return;
		// The launcher deletes the icon if the stub is not installed yet, and
		// it will not notice a row written while it is on screen. Retry until
		// PackageManager has the app; pin() then restarts the launcher.
		let tries = 0;
		const place = async () => {
			tries++;
			const r = await gate.admit(() => exec("/mnt/host/android-webview.sh pin")).catch((e) => ({ stdout: "", stderr: String(e?.message || e) }));
			const out = String(r?.stdout || r?.stderr || "").trim();
			log(`webview pin: ${out || "no reply"}`);
			if (out.startsWith("wait") && tries < 12) setTimeout(place, 5000);
		};
		place();
		timer = setInterval(() => { tick(); }, 1500);
		tick();
	}, () => {});
}

/** autotap=X,Y@S[;X,Y@S...]: taps at pixels of the chosen screen S seconds after boot (tests). */
async function autotaps(vm) {
	for (const t of (await testHookParam("autotap")).split(";").filter(Boolean)) {
		const m = /^(\d+),(\d+)@(\d+)$/.exec(t);
		if (!m) continue;
		const [x, y, s] = m.slice(1).map(Number);
		setTimeout(() => {
			log(`autotap ${x},${y}`);
			vm.evdev?.moveTo((x + 0.5) / screenSize.width, (y + 0.5) / screenSize.height);
			vm.evdev?.tabletButton(BTN_LEFT, true);
			setTimeout(() => vm.evdev?.tabletButton(BTN_LEFT, false), 120);
		}, s * 1000);
	}
}

/** Paint the display (KMS fallback): the scanout's frames from the renderer (3D), else the 2D frame. */
function paint(vm, canvas, isSuperseded) {
	const ctx = canvas.getContext("2d");
	const st = { gl: 0, fb: 0 };
	let raf = 0;
	const frame = () => {
		if (isSuperseded()) {
			raf = 0;
			return;
		}
		const m = vm.display?.mode;
		if (m && (canvas.width !== m.width || canvas.height !== m.height)) {
			canvas.width = m.width;
			canvas.height = m.height;
		}
		const drew = vm.gl?.gpu?.drawFrame(ctx, false);
		if (drew) st.gl++;
		else if (drew === null && m) {
			const f = vm.frame();
			if (f) {
				ctx.putImageData(new ImageData(f.data, f.width), 0, 0);
				st.fb++;
			}
		}
		raf = requestAnimationFrame(frame);
	};
	st.kick = () => { if (!raf && !isSuperseded()) raf = requestAnimationFrame(frame); };
	st.kick();
	return st;
}

/** Wayland host (wland): serves wlandr on vsock:1023 with zero-copy virtio-gpu dmabuf + kwshm. */
function attachWayland(vm, box, stage, kmsCanvas, onActive) {
	const WAYLAND_PORT = 1023;
	const XRGB8888 = 0x34325258, XBGR8888 = 0x34324258;
	const st = { active: false, commits: 0, gpuCommits: 0, gpuImages: 0, shmReads: 0, activeWin: null };
	if (!vm.vsock || !vm.shm) return st;

	const fit = () => {
		const win = st.activeWin;
		if (!win) return;
		const el = win.element;
		const w = el.offsetWidth || screenSize.width, h = el.offsetHeight || screenSize.height;
		const bw = box.clientWidth || w, bh = box.clientHeight || h;
		el.style.transform = `scale(${bw / w}, ${bh / h})`;
	};
	new ResizeObserver(fit).observe(box);

	const buffers = {
		open: async (h) => vm.shm.openId(h.id),
		close: (f) => { void f.close(); },
		view: (f, off, len) => {
			if (!f.inPlace) return null;
			try { st.shmReads++; return f.views(off, len); } catch { return null; }
		},
		readv: (f, reads) => {
			st.shmReads++;
			if (f.inPlace) {
				try { for (const r of reads) f.readSync(r.offset, r.dst.length, r.dst); return; } catch {}
			}
			return Promise.all(reads.map(async (r) => { r.dst.set(await f.read(r.offset, r.dst.length)); })).then(() => {});
		},
		read: (f, off, dst) => buffers.readv(f, [{ offset: off, dst }]),
	};
	const gpu = vm.gl?.gpu ? {
		resolve(ref) {
			st.gpuCommits++;
			if (ref.offset !== 0) return null;
			const r = vm.gl.gpu.image(ref.resource, {
				width: ref.width,
				height: ref.height,
				opaque: ref.format === XRGB8888 || ref.format === XBGR8888,
				flipY: (ref.flags & 1) !== 0,
			});
			const done = (img) => { if (img) st.gpuImages++; return img; };
			return r instanceof Promise ? r.then(done) : done(r);
		},
		release(img) { img.close(); },
	} : undefined;

	const listener = vm.vsock.listen(WAYLAND_PORT);
	let loading = false, started = null, pending = null, idle = null;
	const take = () => {
		if (pending) { const c = pending; pending = null; return Promise.resolve(c); }
		return new Promise((r) => { idle = r; });
	};
	const linkIter = {
		[Symbol.asyncIterator]: () => ({
			next: async () => { const c = await take(); return c ? { value: c, done: false } : { value: undefined, done: true }; },
		}),
		close: () => listener.close(),
	};

	const start = async (first) => {
		loading = true;
		pending = first;
		log(`wayland: wlandr connected (vsock:${WAYLAND_PORT}); loading wland (${gpu ? "dmabuf virtgpu" : "kwshm"})`);
		const W = await import("./wland/client.mjs");
		started = await W.createWland({
			container: stage,
			wasm: "/wland/wland.wasm",
			link: W.createStreamLink(linkIter),
			buffers,
			...(gpu ? { gpu } : {}),
			scale: 1,
			webgl: "never",
			decorations: "client",
			autoFocus: false,
			shortcuts: false,
			clipboard: false,
			dnd: false,
			mount(win) {
				stage.append(win.element);
				st.activeWin = win;
				fit();
				log(`wayland: window mapped (${win.title || win.key})`);
			},
			unmount(win) {
				win.element.remove();
				if (st.activeWin === win) {
					st.activeWin = null;
					st.active = false;
					kmsCanvas.style.display = "";
					onActive(false);
				}
			},
			onEvent(ev) {
				if (ev.type === "commit") {
					st.commits++;
					fit();
					// Keep the KMS canvas until a real frame exists. Mapping an
					// empty Wayland window used to hide it and leave a black screen.
					if (!st.active && st.activeWin) {
						st.active = true;
						kmsCanvas.style.display = "none";
						onActive(true);
						log("wayland: first frame, KMS hidden");
					}
				}
				else if (ev.type === "open") log("wayland: compositor ready");
				else if (ev.type === "close") log("wayland: relay closed");
				else if (ev.type === "error") log(`wayland: error ${ev.detail}`);
			},
		});
		loading = false;
	};

	void (async () => {
		for (;;) {
			const c = await listener.accept();
			if (!c) return;
			if (idle) { const r = idle; idle = null; r(c); }
			else if (!started && !loading) start(c).catch((e) => log(`wayland: load failed: ${e?.message || e}`));
			else c.reset();
		}
	})();
	return st;
}

/**
 * /data: the SDK's persistent data disk, kept in the browser: in OPFS (the
 * browser's file storage for sites, several times faster than IndexedDB)
 * where it is allowed, else IndexedDB (a private window). A visitor's first
 * boot fills it from the template, the pre-booted /data (android-preboot.sh,
 * scripts/make-data-template.mjs); later boots use what is saved and skip
 * the template's download. A new template needs a new `version`. A saved
 * disk of an `earlier` version stays the visitor's /data: Android updates it
 * on boot, as after a system update, but it misses what the new template adds.
 */
const PHONE_DATA = { name: "redroid16-data", version: "preboot-3", earlier: /** @type {string[]} */ ([]), template: "/data-redroid16-preboot-3.kwsparse.gz", size: 4 * 1024 ** 3 };
const TV_DATA = { name: "lineage23-tv-data", version: "preboot-1", earlier: /** @type {string[]} */ ([]), template: "/data-lineage23-tv-preboot-1.kwsparse.gz", size: 2 * 1024 ** 3 };
const DATA = androidTv ? TV_DATA : PHONE_DATA;
const SYSTEM = androidTv ? "tv-system" : "system";

async function fetchBytes(url) {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`/data template: ${url}: HTTP ${res.status}`);
	return new Uint8Array(await res.arrayBuffer());
}

async function fetchTemplate(hosted) {
	if (!hosted) return fetchBytes(DATA.template);
	const res = await fetch(`${DATA.template}.json`, { cache: "no-cache" });
	if (!res.ok) throw new Error(`/data template: ${DATA.template}.json: HTTP ${res.status}`);
	const { size, parts } = await res.json();
	const pieces = await Promise.all(Array.from({ length: parts }, (_, i) => fetchBytes(`${DATA.template}.${i}`)));
	const template = new Uint8Array(size);
	let off = 0;
	for (const p of pieces) {
		template.set(p, off);
		off += p.length;
	}
	if (off !== size) throw new Error(`/data template: ${off} of ${size} bytes`);
	return template;
}

/** data=idb (tests): IndexedDB even where OPFS works */
async function dataBackend() {
	return q.get("data") !== "idb" && (await opfsAvailable().catch(() => false)) ? "opfs" : "idb";
}

/** @param {boolean} hosted @param {"opfs" | "idb"} backend */
async function dataDisk(hosted, backend) {
	/** @param {string} version */
	const at = (version) => /** @type {const} */ ({ name: DATA.name, version, backend });
	let where = at(DATA.version);
	let info = null;
	for (const version of [DATA.version, ...DATA.earlier]) {
		const saved = await dataDiskInfo(at(version));
		if (saved.inUse) throw new Error("/data is open in another tab or window of this site. Close it, then reload this page.");
		if (saved.complete) {
			[where, info] = [at(version), saved];
			break;
		}
	}
	let template;
	if (info?.complete) {
		// saved and usable: the template is not read (an empty one of its size)
		template = encodeKwsparse({ size: DATA.size, blocks: [] });
		const from = where.version === DATA.version ? "" : `, made from ${where.version}`;
		log(`/data: the saved disk (${backend}${from}${info.bytes ? `, ${(info.bytes / 1048576).toFixed(0)} MiB` : ""})`);
	} else {
		ui.stage("Downloading storage image…", 5);
		template = await fetchTemplate(hosted);
		log(`/data: a new disk in ${backend}, from the pre-booted template (${(template.length / 1048576).toFixed(1)} MiB)`);
	}
	ui.chip("chip-store", `This browser · ${backend === "opfs" ? "OPFS" : "IndexedDB"}`, true);
	return /** @type {const} */ ({ kind: "data", template, size: DATA.size, ...where });
}

/**
 * The disk images: on the hosted site they are stored as pieces with a
 * manifest (scripts/build-site.mjs) and read through the service worker
 * (sw.js), which also keeps what was read for the next visit; where the
 * images are whole files (a local `pnpm run dev`) they are read directly.
 */
/** Alpine, the userland that starts Android's init. The site serves it as pieces. */
const DISTRO = "/distros/alpine.erofs";

/**
 * A local server reads whole files from run/ and distros/. The hosted site
 * stores the disks as pieces instead, so this list is only for `pnpm run dev`.
 * Returns the paths that are not there, as the README names them.
 */
async function missingLocalFiles() {
	const files = [
		["/kernel.wasm", "run/kernel.wasm"],
		["/base.cpio", "run/base.cpio"],
		[`/${SYSTEM}.img`, `run/${SYSTEM}.img`],
		["/vendor.img", "run/vendor.img"],
		[DATA.template, `run${DATA.template}`],
		[DISTRO, `distros/${DISTRO.slice(DISTRO.lastIndexOf("/") + 1)}`],
	];
	const missing = [];
	for (const [url, where] of files) {
		const ok = await fetch(url, { method: "HEAD" }).then((r) => r.ok).catch(() => false);
		if (!ok) missing.push(where);
	}
	return missing;
}

async function imageUrls() {
	const hosted = await fetch(`/img/${SYSTEM}.json`, { cache: "no-cache" }).then((r) => r.ok).catch(() => false);
	if (!hosted) return { system: `/${SYSTEM}.img`, vendor: "/vendor.img", distro: DISTRO, hosted: false };
	if (!("serviceWorker" in navigator))
		throw new Error("This browser does not allow service workers here (a private window?), which the page needs to read Android's disk images.");
	await navigator.serviceWorker.register("/sw.js", { scope: "/" });
	await navigator.serviceWorker.ready;
	if (!navigator.serviceWorker.controller) {
		// the first visit: the worker takes this page over as it activates
		await new Promise((resolve) => {
			navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true });
			setTimeout(resolve, 4000);
		});
	}
	if (!navigator.serviceWorker.controller) {
		location.reload();
		await new Promise(() => {});
	}
	log("disk images: pieces through the service worker");
	return { system: `/img/${SYSTEM}.img`, vendor: "/img/vendor.img", distro: "/img/alpine.img", hosted: true };
}

/**
 * One tab at a time owns /data (the SDK leaves the lock to the page), with a
 * lock for each version it may open, since a tab of an older page locks only
 * its own: true if this one holds them all.
 */
async function lockData() {
	if (!navigator.locks) return true;
	/** @type {(() => void)[]} */
	const releases = [];
	for (const version of [DATA.version, ...DATA.earlier]) {
		const held = await new Promise((resolve) => {
			navigator.locks.request(`kwdisk:${DATA.name}-${version}`, { ifAvailable: true }, (lock) => {
				resolve(!!lock);
				return lock ? new Promise((release) => releases.push(() => release(undefined))) : undefined;
			});
		});
		if (!held) {
			for (const release of releases) release();
			return false;
		}
	}
	return true;
}

/** Query chips: the selected half reloads with that param (omitted when it is the default). */
const CPU_DEFAULT = 4, MEM_DEFAULT = androidTv ? 2048 : defaultMemory(navigator), NET_DEFAULT = "1";
function guestCpus() {
	const n = Number(q.get("cpus"));
	return Number.isFinite(n) && n > 0 ? n : CPU_DEFAULT;
}
function guestMem() {
	const n = Number(q.get("mem"));
	return Number.isFinite(n) && n > 0 ? n : MEM_DEFAULT;
}
function guestNet() {
	const net = q.get("net");
	return net === "0" || net === "1" ? net : NET_DEFAULT;
}
function wireChoiceChip(id, param, current, fallback) {
	const el = document.getElementById(id);
	if (!el) return;
	for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ (el.querySelectorAll(`button[data-${param}]`))) {
		const v = btn.dataset[param];
		const on = String(v) === String(current);
		btn.setAttribute("aria-pressed", String(on));
		btn.addEventListener("click", () => {
			if (on) return;
			analytics.capture("emulator_setting_changed", { setting: param, value: String(v) });
			const u = new URL(location.href);
			if (String(v) === String(fallback)) u.searchParams.delete(param);
			else u.searchParams.set(param, v);
			keepSettings(u.searchParams, androidTv);
			location.assign(u);
		});
	}
}
const screenCanvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById("screen"));
if (screenCanvas) [screenCanvas.width, screenCanvas.height] = [screenSize.width, screenSize.height];
document.getElementById("error-reload")?.addEventListener("click", () => location.reload());
wireChoiceChip("chip-cpu", "cpus", guestCpus(), CPU_DEFAULT);
wireChoiceChip("chip-mem", "mem", guestMem(), MEM_DEFAULT);
wireChoiceChip("chip-net", "net", guestNet(), NET_DEFAULT);
wireChoiceChip("chip-px", "px", screenSize.exact ? "exact" : "scaled", PX_DEFAULT);

let lockHeld = false, storageBackend = null, boundExec = null, boundVm = null, boundCapture = null, boundExport = null;
const STORAGE_PREFIX = androidTv ? "tv:" : "";
const local = (() => {
	try {
		return androidTv ? scopedStorage(localStorage, STORAGE_PREFIX) : localStorage;
	} catch {
		return null;
	}
})();
const phoneMode = document.documentElement.classList.contains("phone");
let agentOn = agentToolsEnabled(local, phoneMode);
const jobs = createJobs();
const gate = createGate({ onWait: (n) => toast(`Waiting for ${n} running task${n === 1 ? "" : "s"}…`, true) });
let markExec;
const execReady = new Promise((r) => { markExec = r; });
const execLater = (cmd, opts) => execReady.then((run) => run(cmd, opts));
const installer = createInstaller({
	exec: execLater,
	readiness,
	gate,
	say: (msg, sticky) => toast(msg, sticky, "apk"),
	report: ({ ok, reason, extension, sizeMb, webview, seconds }) => {
		const props = { success: ok, failure_reason: reason, extension, size_mb: sizeMb, is_webview: webview, seconds };
		analytics.capture("apk_install_finished", props);
		analytics.log(ok ? "info" : "warn", "apk install finished", props);
	},
});
mountFdroid((file) => installer.installQueued(file));
if (androidTv) {
	const button = /** @type {HTMLButtonElement} */ (document.getElementById("install-stremio"));
	button.onclick = async () => {
		button.disabled = true;
		toast("Downloading Stremio…", true, "apk");
		try {
			const file = await downloadApk({
				file: "Stremio.apk", size: 95701510,
				sha256: "caaf4faba423a47c3174eda08b94057956ce32af616c6377b3485f4f5dec993c",
			}, "/stremio-1.10.4.apk", "Stremio");
			const result = await installer.installQueued(file);
			if (result.ok && guestNet() === "0") toast("Stremio installed. Turn on Internet to sign in.", false, "apk");
		} catch (error) {
			toast(`Stremio: ${error.message || "Download failed."}`, false, "apk");
		} finally {
			button.disabled = false;
		}
	};
}

const uploads = new Map();
let uploadCount = 0;
function stageUpload(file) {
	const id = `u${++uploadCount}`;
	uploads.set(id, file);
	log(`upload ${id}: ${file.name} (${file.size} bytes)`);
	return id;
}
function wireAgentUpload() {
	const input = /** @type {HTMLInputElement | null} */ (document.getElementById("agent-upload"));
	input?.addEventListener("change", () => {
		for (const file of input.files ?? []) stageUpload(file);
		input.value = "";
	});
}
wireAgentUpload();
let storeOpening = null;
const browserStorage = { opfsRoot: () => navigator.storage.getDirectory(), openDb: (name, version) => indexedDB.open(name, version) };
const checkpointStore = () =>
	(storeOpening ??= dataBackend().then((backend) => openStore(backend, browserStorage, androidTv ? "-tv" : "")).catch((e) => {
		storeOpening = null;
		throw e;
	}));
const store = {
	list: () => checkpointStore().then((s) => s.list()),
	put: (name, file, o) => checkpointStore().then((s) => s.put(name, file, o)),
	get: (name) => checkpointStore().then((s) => s.get(name)),
	remove: (name) => checkpointStore().then((s) => s.remove(name)),
	has: (name) => checkpointStore().then((s) => s.has(name)),
};
function download(blob, name) {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
const IMPORT_WAIT_MS = 10_000;
function importInWorker(bytes, o) {
	const worker = new Worker(new URL("./agent/disk-worker.js", import.meta.url), { type: "module" });
	return new Promise((resolve, reject) => {
		worker.onmessage = ({ data }) => (data.ok ? resolve(data.blocks) : reject(new Error(data.message)));
		worker.onerror = (e) => reject(new Error(e.message || "the disk worker did not start"));
		worker.postMessage({ op: "import", bytes, ...o }, [bytes]);
	}).finally(() => worker.terminate());
}
async function restoreCheckpoint({ name, untrusted }, backend) {
	const stored = await store.get(name);
	if (!stored) throw new Error(`no checkpoint named "${name}" in this browser`);
	const trusted = !untrusted && !stored.untrusted;
	if (!trusted) markUntrusted(local, backend);
	const { imageOffset } = await readHeader(stored.file);
	const bytes = await stored.file.slice(imageOffset).arrayBuffer();
	const o = { name: DATA.name, version: DATA.version, size: DATA.size, waitMs: IMPORT_WAIT_MS };
	const blocks = backend === "opfs" ? await importInWorker(bytes, o) : (await importDataDisk(bytes, { ...o, backend })).blocks;
	if (trusted) clearUntrusted(local, backend);
	return { blocks, sizeMb: roundTenths(stored.file.size / 1048576) };
}
const DEVICE_ACTIONS = new Set(["checkpoint_save", "checkpoint_restore", "checkpoint_download", "checkpoint_delete", "restart_android", "reboot", "factory_reset"]);
let agentRunning = 0, agentLastName = "";
const showAgentLast = () => {
	const el = document.getElementById("agent-last");
	if (el) el.textContent = agentRunning ? `${agentLastName} · running` : agentLastName;
};
const registry = createRegistry({
	jobs,
	gate,
	isEnabled: () => agentOn,
	phase: () => readiness.phase,
	holdsLock: () => lockHeld,
	onCall: ({ name, args }) => {
		if (DEVICE_ACTIONS.has(name)) analytics.capture("device_action_performed", { action: name });
		log(`agent: ${callSummary(name, args)}`);
		agentRunning++;
		agentLastName = name;
		showAgentLast();
		const started = performance.now();
		return ({ via, result, error }) => {
			agentRunning--;
			showAgentLast();
			if (name.startsWith("checkpoint_")) void agentUi.refresh();
			const ms = performance.now() - started;
			toolTally.record({ tool: name, via, ...callOutcome({ result, error }), ms });
			if (name === "checkpoint_save") {
				analytics.capture("checkpoint_saved", {
					success: !error,
					error_code: error?.code ?? null,
					to: args.to === "file" ? "file" : "browser",
					size_mb: result ? roundTenths(result.bytes / 1048576) : null,
					seconds: roundTenths(ms / 1000),
				});
			}
		};
	},
	onReject: ({ name, via, code }) => toolTally.record({ tool: name, via, outcome: "rejected", code }),
});
const createCameraCanvas = (width, height) => new OffscreenCanvas(width, height);
const cameraImage = createImageSource({ createCanvas: createCameraCanvas });
const cameraScene = createSceneSource({ createCanvas: createCameraCanvas, now: () => performance.now() });
const cameraGrabber = createTrackGrabber({ createVideo: () => document.createElement("video"), createCanvas: createCameraCanvas });
const cameraWebcam = createWebcamSource({
	mediaDevices: { getUserMedia: async (constraints) => navigator.mediaDevices.getUserMedia(constraints) },
	grab: cameraGrabber.grab,
	release: cameraGrabber.release,
	convert: convertFrame,
	setInterval: (fn, ms) => setInterval(fn, ms),
	clearInterval: (id) => clearInterval(id),
});
const cameraStill = {
	set: (bitmap) => {
		cameraScene.setPoster(bitmap);
		cameraImage.setImage(bitmap);
	},
	has: () => cameraImage.hasImage(),
};
const decodeImage = (file) => createImageBitmap(file);
const CAMERA_KEY = "undroid.camera.source";
const CAMERA_SOURCES = ["scene", "webcam", "image"];
let renderCamera;
let savedCameraSource = (() => {
	try {
		const v = local?.getItem(CAMERA_KEY) ?? null;
		return CAMERA_SOURCES.includes(v) ? v : null;
	} catch {
		return null;
	}
})();
const cameraSwitch = createCameraSwitch({
	sources: { image: cameraImage, scene: cameraScene, webcam: cameraWebcam },
	initial: savedCameraSource && savedCameraSource !== "image" ? savedCameraSource : "scene",
	onChange: (status) => {
		if (status.source !== savedCameraSource) {
			savedCameraSource = status.source;
			try {
				local?.setItem(CAMERA_KEY, status.source);
			} catch {}
		}
		renderCamera?.(status);
	},
});
let renderComputer;
const computer = createComputerLink({
	WebSocket,
	WebSocketStream: /** @type {any} */ (globalThis).WebSocketStream,
	storage: local,
	permission: localNetworkPermission,
	loopbackPage: servedLocally,
	log,
	onChange: (s) => renderComputer?.(s),
});
defineTools(registry, {
	exec:(cmd, opts) => (boundExec ? boundExec(cmd, opts) : Promise.reject(new AgentError("NOT_READY", "Android has not started yet"))),
	queue: createQueue(),
	jobs,
	readiness,
	now: () => performance.now(),
	screen: screenSize,
	machine: () => ({ cpus: guestCpus(), mem: guestMem(), net: guestNet() === "1", storage: storageBackend }),
	agentEnabled: () => agentOn,
	quota: async () => {
		const e = await navigator.storage?.estimate?.();
		return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : null;
	},
	computer: () => computer.state(),
	camera: () => cameraSwitch.state(),
	cameraSwitch,
	cameraImage: cameraStill,
	decodeImage,
	evdev:() => boundVm?.evdev,
	sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
	capture: (o) => (boundCapture ? boundCapture(o) : Promise.reject(new AgentError("NOT_READY", "the screen is not there yet"))),
	gate,
	sync: async (o) => (boundVm ? boundVm.sync(o) : true),
	reload: () => location.reload(),
	defer: (fn) => setTimeout(fn, 300),
	local,
	ui: { restarting: (text) => ui.restarting(text), say: (text, sticky) => toast(text, sticky, "agent"), ready: () => ui.ready() },
	installer,
	uploads,
	fetch: (url, init) => fetch(url, init),
	exportData: () => (boundExport ? boundExport() : Promise.reject(new AgentError("NOT_READY", "Android has not started yet"))),
	gzip: gzipBlob,
	store,
	download,
	data: { name: DATA.name, version: DATA.version, size: DATA.size },
	date: () => new Date(),
});
exposeWindow(window, registry, VERSION);
const agentUi = mountAgentUi({ registry, jobs, readiness, store, stage: stageUpload, say: (text, sticky) => toast(text, sticky, "page") });
const computerRoot = document.getElementById("computer");
if (computerRoot) {
	renderComputer = mountComputerUi({
		link: computer,
		root: computerRoot,
		onPaired: () => analytics.capture("computer_helper_linked"),
		reboot: () => {
			const b = /** @type {HTMLButtonElement | null} */ (document.getElementById("dev-reboot"));
			if (b && !b.disabled) b.click();
			else location.reload();
		},
	});
}
const cameraRoot = document.getElementById("camera");
if (cameraRoot) {
	renderCamera = mountCameraUi({
		root: cameraRoot,
		cameraSwitch,
		cameraImage: cameraStill,
		decodeImage,
	});
	renderCamera(cameraSwitch.state());
}
renderComputer?.(computer.state());
const linkComputer = () => computer.atBoot({ timeoutMs: 1500 });
let webMcp = null;
let webMcpReported = false;
function reportWebMcp(registered) {
	if (webMcpReported) return;
	webMcpReported = true;
	analytics.capture("webmcp_status", { available: webMcpAvailable(document, navigator), agent_tools_on: agentOn, tools_registered: registered });
}
function syncWebMcp() {
	webMcp?.abort();
	webMcp = null;
	if (!agentOn) return reportWebMcp(0);
	const run = new AbortController();
	webMcp = run;
	registerWebMcp(document, navigator, registry, run.signal).then(
		(n) => {
			if (n) log(`agent: ${n} of ${registry.list().length} tools registered with WebMCP`);
			if (!run.signal.aborted) reportWebMcp(n);
		},
		(e) => {
			log(`agent: WebMCP: ${e?.message || e}`);
			if (!run.signal.aborted) reportWebMcp(0);
		},
	);
}
function wireAgentChip() {
	const el = document.getElementById("chip-agent");
	if (!el) return;
	const buttons = /** @type {HTMLButtonElement[]} */ ([...el.querySelectorAll("button[data-agent]")]);
	const show = () => {
		for (const b of buttons) b.setAttribute("aria-pressed", String((b.dataset.agent === "on") === agentOn));
	};
	for (const b of buttons) {
		b.addEventListener("click", () => {
			agentOn = b.dataset.agent === "on" && !phoneMode;
			analytics.capture("agent_tools_toggled", { enabled: agentOn });
			try {
				if (agentOn) local?.removeItem(ENABLED_KEY);
				else local?.setItem(ENABLED_KEY, "off");
			} catch {}
			show();
			syncWebMcp();
		});
	}
	addEventListener("storage", (e) => {
		if (e.key !== STORAGE_PREFIX + ENABLED_KEY && e.key !== null) return;
		agentOn = agentToolsEnabled(local, phoneMode);
		show();
		syncWebMcp();
	});
	show();
}
wireAgentChip();
syncWebMcp();

const SOUND_MUTED_KEY = "undroid:sound-muted";
const audio = q.get("sound") === "0" ? null : createAudioOut({ muted: storedFlag(SOUND_MUTED_KEY), log });
// Web Audio takes a while to start, which would cut the start of Android's
// first sound: it starts at the visitor's first press instead
if (audio) for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => audio.resume(), { capture: true, once: true });
function storedFlag(key) {
	try {
		return local?.getItem(key) === "1";
	} catch {
		return false;
	}
}
function wireSoundChip() {
	const el = document.getElementById("chip-sound");
	if (!el) return;
	const buttons = /** @type {HTMLButtonElement[]} */ ([...el.querySelectorAll("button[data-sound]")]);
	const show = () => {
		const on = !!audio && !audio.muted;
		for (const b of buttons) {
			b.setAttribute("aria-pressed", String((b.dataset.sound === "on") === on));
			b.disabled = !audio;
		}
	};
	for (const b of buttons) {
		b.addEventListener("click", () => {
			if (!audio) return;
			audio.muted = b.dataset.sound === "off";
			analytics.capture("emulator_setting_changed", { setting: "sound", value: b.dataset.sound });
			try {
				if (audio.muted) local?.setItem(SOUND_MUTED_KEY, "1");
				else local?.removeItem(SOUND_MUTED_KEY);
			} catch {}
			if (!audio.muted) audio.resume();
			show();
		});
	}
	show();
}
wireSoundChip();
requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add("ui-live")));
if (agentOn) console.info("Undroid agent tools are on. Call undroid.help() to list them.");
if (screenSize.custom) {
	document.getElementById("chip-px").hidden = true;
	const pxCustom = document.getElementById("px-custom");
	const resolution = `${screenSize.width}×${screenSize.height}`;
	pxCustom.textContent = androidTv ? resolution : `${resolution} at ${screenSize.dpi} dpi, from the link`;
	pxCustom.hidden = false;
}

const WEBVIEW_LEFT = "the checkpoint's WebView could not be removed";
const SCRUB_LEFT = "files the page removes from an uploaded checkpoint (its WebView, its class path list) could not be removed";
const SCRUB_FAILED = 4;
const DATA_UNMOUNTED = "the checkpoint's data disk did not mount: it holds a broken filesystem. A factory reset creates a new data disk";
const MOUNT_FAILED = 5;

async function beforeFirstReady(exec, backend) {
	if (!local || !isUntrusted(local, backend)) return true;
	let check;
	try {
		check = await checkWebView(exec);
	} catch (e) {
		check = { ok: false, removed: false, output: e?.message || String(e) };
	}
	log(`checkpoint: WebView check: ok=${check.ok} removed=${check.removed} ${check.output}`);
	if (check.ok) {
		clearUntrusted(local, backend);
		return true;
	}
	if (readiness.phase === "booting") ui.error("Checkpoint restore failed", WEBVIEW_LEFT);
	return false;
}

// A first WebGL context can block its thread for a second while the GPU
// process starts (SwiftShader), so the check runs in a throwaway worker.
// Android draws on this thread, which can have WebGL 2 when a worker has not.
/** @returns {Promise<string>} the renderer's name, "" without WebGL 2 */
function findWebgl2() {
	const scratchCanvas = () => (typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1) : null);
	const onThisThread = () => webgl2Renderer(scratchCanvas());
	const url = URL.createObjectURL(new Blob([`postMessage((${webgl2Renderer})((${scratchCanvas})()))`], { type: "text/javascript" }));
	return new Promise((resolve) => {
		const worker = new Worker(url);
		const done = (/** @type {string} */ renderer) => {
			worker.terminate();
			URL.revokeObjectURL(url);
			resolve(renderer);
		};
		worker.onmessage = (e) => done((typeof e.data === "string" && e.data) || onThisThread());
		worker.onerror = () => done(onThisThread());
	});
}

async function main() {
	const cpus = guestCpus(), mem = guestMem();
	ui.stage("Checking browser support…", 1);
	// What this browser lacks for Android here, said plainly
	if (!crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
		const { title, text } = isolationFailure(navigator.userAgent);
		return ui.error(title, text);
	}
	const support = await checkSupport();
	if (!support.ok) {
		log(`unsupported: ${support.problems.join("; ")}`);
		const { title, text } = supportFailure(support);
		return ui.error(title, text);
	}
	const renderer = await findWebgl2();
	if (!renderer)
		return ui.error("No WebGL 2", "Android's graphics run on WebGL 2, which this browser has turned off or does not have. Check that hardware acceleration is on.");
	log(`webgl2: ${renderer}`);
	const piecesAtStart = beforeCutoff(cachedPieces(() => globalThis.caches));
	ui.stage("Locating Android images…", 2);
	const useWayland = !androidTv && q.get("wayland") !== "0";
	log(`isolated=${crossOriginIsolated} cpus=${cpus} mem=${mem}MiB net=${guestNet() === "1" ? "on" : "off"} screen=${screenSize.width}x${screenSize.height}@${screenSize.dpi} wayland=${useWayland}`);
	const abs = (p) => new URL(p, location.href).href;
	const img = await imageUrls();
	bootClock.mark("images");
	const bootImages = [img.system, img.vendor, img.distro].map((path) => abs(path.replace(/\.img$/, "/")));
	if (!img.hosted) {
		const missing = await missingLocalFiles();
		if (missing.length) {
			log(`missing ${missing.join(", ")}`);
			ui.error("Images are not built",
				`These files are not in this checkout: ${missing.join(", ")}. Alpine is pnpm run fetch-alpine. The kernel and the Android images are built, as docker/README.md describes, and copied into run/. Then reload.`);
			return;
		}
	}
	ui.stage("Preparing storage…", 3);
	if (!(await lockData())) {
		readiness.set("locked");
		log("already running in another tab");
		ui.error("Already open in another tab", "Android is running in another tab or window of this site. Close it, then reload this page.");
		return;
	}
	const computerWisp = linkComputer();
	lockHeld = true;
	const backend = await dataBackend();
	storageBackend = backend;
	const pending = local && peekPending(local, backend);
	if (pending?.kind === "reset") {
		ui.stage("Erasing the device…", 4);
		try {
			await runReset({ resetDataDisk }, DATA, backend);
			clearPending(local, backend);
			log(`/data: erased by a factory reset (${backend})`);
		} catch (e) {
			ui.error("Factory reset failed", e?.message || String(e));
			return;
		}
	}
	if (pending?.kind === "restore") {
		ui.stage("Restoring checkpoint…", 4);
		const started = performance.now();
		const reportRestore = (success, sizeMb = null) =>
			analytics.capture("checkpoint_imported", { success, size_mb: sizeMb, seconds: roundTenths((performance.now() - started) / 1000), storage_backend: backend });
		try {
			const { blocks, sizeMb } = await restoreCheckpoint(pending, backend);
			clearPending(local, backend);
			log(`/data: restored checkpoint "${pending.name}" (${blocks} blocks, ${backend})`);
			reportRestore(true, sizeMb);
		} catch (e) {
			clearPending(local, backend);
			log(`/data: checkpoint restore failed: ${e?.stack || e}`);
			reportRestore(false);
			ui.error("Checkpoint restore failed", e?.message || String(e));
			return;
		}
	}
	// eth0: the SDK's user-mode network (DHCP 10.0.2.15, DNS). Its TCP goes
	// through the Wisp relay at /wisp/: cloudflare/worker.js on the site,
	// scripts/wisp-node.mjs on the local servers.
	const wss = location.protocol === "https:" ? "wss" : "ws";
	const wispTok = /** @type {HTMLMetaElement | null} */ (document.querySelector("meta[name=undroid-wisp]"))?.content;
	const hostedWisp = `${wss}://${location.host}/wisp/${wispTok ? `?t=${encodeURIComponent(wispTok)}` : ""}`;
	const viaComputer = await computerWisp;
	const relay = guestNet() === "0" ? null : viaComputer ?? hostedWisp;
	const throughComputer = relay !== null && relay === viaComputer;
	computer.setInternet(throughComputer ? "computer" : "site");
	const networkRoute = relay === null ? "off" : throughComputer ? "computer" : "site";
	if (throughComputer) log("network: Android's internet goes through this computer's helper");
	// Install works from the start: files picked or dropped early wait for
	// Android, with a message on the screen
	const installApks = wireApkInstall(installer);
	for (const id of ["apk-pick", "apk-fab"]) {
		const el = /** @type {HTMLButtonElement | null} */ (document.getElementById(id));
		if (el) el.disabled = false;
	}
	/** @type {import("./sdk/web.mjs").DiskSpec[]} */
	const disks = [
		{ kind: "http", url: abs(img.system), readOnly: true },
		{ kind: "http", url: abs(img.vendor), readOnly: true },
		await dataDisk(img.hosted, backend),
	];
	bootClock.mark("storage");
	const dataIndex = disks.findIndex((d) => d.kind === "data");
	piecesAtStart.cutoff();
	const showRelayNotice = relay && !throughComputer ? watchRelayNotice(document.getElementById("relay-notice")) : null;
	const guestFiles = fetchGuestFiles(SCRIPTS);
	guestFiles.catch(() => {});
	ui.stage("Loading Linux kernel…", 8);
	const keyboard = createKeyboard();
	const vm = await createKernel({
		kernel: "/kernel.wasm",
		initrd: "/base.cpio",
		cmdline: CMDLINE,
		// Keep address randomization enabled for installed Android apps.
		aslr: true,
		distro: img.distro,
		disks,
		cpus,
		memoryMiB: mem,
		// CPU threads block (memory.atomic.wait32), which the page's main
		// thread may not: the kernel runs in a worker (virtio-gpu there,
		// its virgl renderer here)
		worker: true,
		gl: true,
		gpu: true,
		camera: cameraSwitch,
		shm: useWayland,
		display: { width: screenSize.width, height: screenSize.height },
		...(relay ? { net: { kind: "net", backend: { kind: "wisp", servers: relay } } } : {}),
		...(audio ? { sound: audio } : {}),
		onInput: keyboard.onInput,
		onProgress: (progress) => {
			if (progress.stage === "download") {
				if (progress.what === "kernel") ui.detail(progress.done ? "Compiling Linux kernel…" : "Downloading Linux kernel…");
				else ui.detail(progress.done ? "Preparing the virtual machine…" : "Downloading boot image…");
			} else if (progress.stage === "compiled") ui.stage("Loading boot image…", 10);
			else if (progress.stage === "start") ui.stage("Starting Linux kernel…", 14);
		},
		log: (m) => {
			showRelayNotice?.(m);
			if (relayWatch.line(m) === "unavailable") analytics.capture("network_relay_unavailable", { ...relayWatch.state(), network_route: networkRoute });
			log(`kernel: ${m}`);
		},
	});
	readiness.set("kernel");
	computer.attachVm(vm.vsock);
	log(`booted (transport ${vm.transport})`);
	ui.stage("Setting up Android…", 16);
	const box = document.getElementById("screen-box");
	const canvas = document.getElementById("screen");
	const stage = document.getElementById("wl-stage");
	let wl = { active: false, commits: 0, gpuCommits: 0, gpuImages: 0, shmReads: 0, activeWin: null };
	const st = paint(vm, canvas, () => wl.active);
	if (useWayland) wl = attachWayland(vm, box, stage, canvas, (active) => { if (!active) st.kick(); });
	wireInput(vm, box, keyboard);
	readiness.untilReady().then(() => keepStorage(navigator.storage)).then((kept) => log(`storage persistence: ${kept}`), () => {});
	boundCapture = (o) => capture({ kmsCanvas: canvas, wl, screen: screenSize }, o);
	void autotaps(vm);
	// The app flushes the guest's disks on quit and when hidden (KW.sync()).
	window.KW = {
		started: true,
		sync: (opts) => vm.sync(opts),
		stats: () => vm.stats(),
		wayland: () => ({ ...wl, activeWin: !!wl.activeWin }),
		sound: () => audio && { ...audio.stats(), output: audio.state, playing: audio.playing, muted: audio.muted },
	};
	syncWhenHidden((opts) => vm.sync(opts), document, window);

	// Format concise JIT and block I/O telemetry from vm.stats().
	const fmtStats = () => {
		const s = vm.stats();
		const j = s?.jit, b = s?.block;
		const mb = (n) => ((n || 0) / 1048576).toFixed(1);
		const jit = j ? `compiled=${j.compiled} live=${j.live} ret=${j.retained}/${j.maxRetained} nudge=${j.gcNudges} ref=${j.refused} ms=${Math.round(j.compileMs || 0)}` : "none";
		const blk = b ? `r=${b.reads}(${mb(b.bytesRead)}M) w=${b.writes}(${mb(b.bytesWritten)}M) f=${b.flushes}` : "none";
		const wls = useWayland ? ` wl={act=${wl.active ? 1 : 0} c=${wl.commits} gpu=${wl.gpuImages}/${wl.gpuCommits} shm=${wl.shmReads}}` : "";
		return `jit={${jit}} blk={${blk}}${wls}`;
	};

	// exec as root; `timeout` is how long to wait for the guest's terminal
	// server (connect and handshake), not for the program
	const exec = (cmd, opts = {}) => vm.exec("sh", ["-c", cmd], { user: "root", timeout: 300_000, ...opts });
	markExec(exec);
	boundExec = exec;
	boundVm = vm;
	boundExport = () => vm.exportDisk(dataIndex);
	// The bring-up scripts into the guest, then Android's init in the background.
	const unpacked = await exec("mkdir -p /mnt/host && tar -x -f - -C /mnt/host", { input: await guestFiles });
	if (unpacked.exitCode !== 0) throw new Error(`guest files: tar exit ${unpacked.exitCode}: ${unpacked.stderr}`);
	readiness.set("booting");
	wireOnDemandWebView(exec, readiness, installer, gate);
	// installapk=URL@S (tests): install the APK at URL, on this server,
	// S seconds after boot, as a dropped file would be
	// (several: URL@S;URL@S)
	for (const t of (await testHookParam("installapk")).split(";").filter(Boolean)) {
		const ia = /^(.+)@(\d+)$/.exec(t);
		const url = ia && URL.parse(ia[1], location.href);
		if (url?.origin === location.origin) setTimeout(async () => {
			const res = await fetch(url);
			const name = decodeURIComponent(url.pathname.split("/").pop());
			installApks([new File([await res.blob()], name)]);
		}, Number(ia[2]) * 1000);
	}
	log("scripts in the guest; starting Android's init");
	ui.stage("Loading Android system files…", 20, 92);
	// Ready: Android says its boot completed and user 0 is unlocked, or waits at the lock
	// screen for its PIN (then a moment for the launcher to draw).
	// One probe at a time. The old 2s poll started a new shell even when the last
	// getprop was still running, and the page logged nothing until this flipped.
	// timeout runs inside Android: outside, it kills only nsenter, and the command
	// nsenter -p forked keeps the probe's output open. system_server holds a copy of
	// cmd's output while its handler runs, so the whole probe has a deadline too.
	const PROBE_SECONDS = 15;
	const PROBE_LIMIT_MS = 60_000;
	const READY_LINE = "ANDROID_READY";
	const probeCmd = "IPID=$(ps -o pid,args | awk '$2 == \"/system/bin/init\" && $3 == \"second_stage\" {print $1; exit}'); " +
		"if [ -z \"$IPID\" ]; then echo NOINIT; exit 0; fi; " +
		"T=\"nsenter -t $IPID -m -p -u -r -w /system/bin/timeout 8\"; P=\"$T /system/bin/getprop\"; C=\"$T /system/bin/cmd\"; " +
		`ready() { [ "$($P sys.boot_completed)" = 1 ] && ${userReady("$C")}; }; ` +
		`end=$(($(cut -d. -f1 /proc/uptime) + ${PROBE_SECONDS})); R=; ` +
		`while [ "$(cut -d. -f1 /proc/uptime)" -lt "$end" ]; do if ready; then R=1; break; fi; sleep 1; done; ` +
		"$P | grep -E '^\\[(sys\\.boot_completed|init\\.svc\\.(zygote|system_server|surfaceflinger|bootanim))\\]:'; " +
		`U=$($C activity get-started-user-state 0 2> /dev/null); if [ -n "$U" ]; then echo "user0=$U"; fi; if [ -n "$R" ]; then echo ${READY_LINE}; fi`;
	const screenProbeCmd = "IPID=$(ps -o pid,args | awk '$2 == \"/system/bin/init\" && $3 == \"second_stage\" {print $1; exit}'); " +
		"W=\"timeout 8 nsenter -t $IPID -m -p -u -r -w /system/bin/cmd window\"; $W size; $W density";
	const reportReady = (props) => {
		const nav = /** @type {Navigator & { deviceMemory?: number }} */ (navigator);
		const gpu = probeGpuClass(document.createElement("canvas").getContext("webgl2"));
		return sendWithin({
			work: img.hosted ? Promise.all([piecesAtStart.result, cachedPieces(() => globalThis.caches)]) : Promise.resolve([null, null]),
			ms: 1000,
			fallback: [null, null],
			onLeave: (handler) => {
				addEventListener("pagehide", handler);
				return () => removeEventListener("pagehide", handler);
			},
			send: ([before, after], leaving) =>
				analytics.capture(
					"android_ready",
					{
						...props,
						emulator_phase: "ready",
						...bootClock.durations(),
						gpu_class: gpu,
						cpu_threads: navigator.hardwareConcurrency ?? null,
						device_memory_gb: nav.deviceMemory ?? null,
						network_route: networkRoute,
						...imageCacheProps(before, after, bootImages),
					},
					leaving ? BEACON : undefined,
				),
		});
	};
	const HEALTH_AFTER_MS = 60_000;
	const watchHealth = () => {
		const readyAt = performance.now();
		const sample = (when, options = undefined) => {
			const heap = /** @type {Performance & { memory?: { usedJSHeapSize: number } }} */ (performance).memory?.usedJSHeapSize;
			analytics.capture("session_health", {
				sample: when,
				minutes_since_ready: roundTenths((performance.now() - readyAt) / 60_000),
				...healthProps(vm.stats(), wl),
				js_heap_mb: heap ? roundTenths(heap / 1048576) : null,
				...relayWatch.state(),
			}, options);
		};
		setTimeout(() => sample("ready_60s"), HEALTH_AFTER_MS);
		addEventListener("pagehide", () => sample("page_hide", BEACON), { once: true });
	};
	const boot = readiness.bootId;
	const watching = () => readiness.isCurrent(boot) && readiness.phase === "booting";
	const watchBoot = async () => {
		if (!watching()) return;
		let text;
		try {
			const r = await exec(probeCmd, { timeout: 20_000, signal: AbortSignal.timeout(PROBE_LIMIT_MS) });
			text = String(r?.stdout || "");
		} catch (e) {
			log(`boot: probe failed (${e?.message || e}); ${fmtStats()}`);
			if (watching()) setTimeout(watchBoot, 10_000);
			return;
		}
		const props = {};
		for (const line of text.split("\n")) {
			const m = /^\[([^\]]+)\]: \[([^\]]*)\]/.exec(line.trim());
			if (m) props[m[1]] = m[2];
		}
		const svc = (n) => props[`init.svc.${n}`] || "down";
		const user0 = /^user0=(.+)$/m.exec(text)?.[1] || "down";
		if (text.split("\n").includes(READY_LINE)) {
			log("Android is ready (boot completed)");
			if (!(await beforeFirstReady(exec, backend))) return;
			readiness.markReady(boot);
			analytics.log("info", "android boot completed", { boot_seconds: readiness.bootSecs, storage_backend: backend });
			void reportReady({
				boot_seconds: readiness.bootSecs,
				cpus,
				mem_mib: mem,
				network_enabled: guestNet() === "1",
				storage_backend: backend,
				wayland: useWayland,
			});
			watchHealth();
			exec(screenProbeCmd, { timeout: 20_000 })
				.then((r) => log(`screen: ${describeScreenProbe(r)}`))
				.catch((e) => log(`screen: probe failed (${e?.message || e})`));
			// nettest=1 (tests): Android's network report into the page's log
			if (q.get("nettest")) setTimeout(() => exec("NET_LOG=6 /mnt/host/android-net.sh")
				.then((r) => log(`nettest:\n${r.stdout}${r.stderr}`)), Number(q.get("nettest")) * 1000 || 20_000);
			// timeline=S (tests): Android's boot timeline into the page's log, S seconds after boot
			if (q.get("timeline")) setTimeout(() => exec("/mnt/host/android-timeline.sh")
				.then((r) => log(`timeline:\n${r.stdout}${r.stderr}`)), Number(q.get("timeline")) * 1000 || 5_000);
			ui.stage("Opening Android home screen…", 96);
			setTimeout(() => ui.ready(), 1500);
			return;
		}
		const noinit = text.includes("NOINIT");
		if (!text.trim()) log(`boot: no status yet; ${fmtStats()}`);
		else {
			if (svc("system_server") === "running") ui.detail("Opening Android home screen…");
			else if (!noinit) ui.detail("Starting Android services…");
			log(`boot: ${noinit ? "init not up yet" : `zygote=${svc("zygote")} system_server=${svc("system_server")} surfaceflinger=${svc("surfaceflinger")} bootanim=${svc("bootanim")} user0=${user0}`}; ${fmtStats()}`);
		}
		if (watching()) setTimeout(watchBoot, noinit ? 2_000 : text.trim() ? 0 : 10_000);
	};
	setTimeout(watchBoot, 8_000);
	const untrustedEnv = local && isUntrusted(local, backend) ? "UNDROID_UNTRUSTED_DATA=1 " : "";
	exec(`${untrustedEnv}UNDROID_TV=${androidTv ? 1 : 0} REPORT=0 ANDROID_WAYLAND=${useWayland ? 1 : 0} REDROID_DPI=${screenSize.dpi} /mnt/host/android-init.sh > /tmp/init-report.txt 2>&1; ended=$?; tail -n 1 /tmp/init-report.txt; exit $ended`)
		.then((r) => {
			const why = r.stdout.trim() || `android-init.sh: exit ${r.exitCode}`;
			log(`android-init.sh ended: exit ${r.exitCode}: ${why}`);
			if (r.exitCode === SCRUB_FAILED) ui.error("Checkpoint restore failed", SCRUB_LEFT);
			else if (r.exitCode === MOUNT_FAILED) ui.error("Checkpoint restore failed", DATA_UNMOUNTED);
			else ui.error(readiness.phase === "ready" ? "Android stopped" : "Android could not start", why);
		}).catch((e) => log(`init: ${e}`));
	vm.gl?.ready?.then((r) => log(`GL renderer: ${r}`)).catch((e) => log(`GL: ${e}`));
}

// idle=1: draw the page and do not boot
if (q.get("idle") === "1") {
	log("idle: not booting");
	void linkComputer();
} else main().catch((e) => {
	log(`error: ${e?.stack || e}`);
	ui.error("Android could not start", String(e?.message || e));
});
