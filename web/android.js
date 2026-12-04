// SPDX-License-Identifier: MIT
// Android 16 (redroid, with microG) on unkernel in the browser, with GPU
// rendering: the Android SMP kernel, Alpine as the host userland that starts
// Android's init (android-init.sh), the system image, redroid's vendor image
// (Mesa, gralloc.gbm, its composer and redroid-scanout) and a data disk, all
// read with Range requests; GL on the page's WebGL2 (virgl) and a virtio-gpu
// with 3D, whose scanout (what Android's composer shows) is painted into the
// canvas.
//
// Query: cpus= (2 or 4, default 4), mem= (MiB, 1024 or 2048, default 2048),
// wait= (seconds android-init.sh waits, 1800), idle=1 (draw the page, do not
// boot), net=0 (no relay; default on), screen= (360x640, 360x800 or 411x914
// in dp, default 360x640, or any portrait WxH@DPI in pixels), px=exact (a
// preset's real pixels and density; default scaled, 540 px wide),
// wayland=0, data=idb and nettest= (tests), and autotap= and installapk=
// (tests, on a local dev server started with UNDROID_TEST_HOOKS=1).
import { createKernel, domCodeToLinux, BTN_LEFT, opfsAvailable, dataDiskInfo, encodeKwsparse } from "./sdk/web.mjs";
import { screenChoice, screenQuery, describeScreenProbe, SCREEN_DEFAULT, PX_DEFAULT } from "./screen.js";

const q = new URLSearchParams(location.search);
const screenSize = screenChoice(q);
const servedLocally = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
async function testHookParam(name) {
	const value = servedLocally ? q.get(name) : null;
	if (!value) return "";
	const on = await fetch("./test-hooks", { method: "HEAD" }).then((r) => r.status === 204, () => false);
	return on ? value : "";
}
const t0 = performance.now();
const secs = () => ((performance.now() - t0) / 1000).toFixed(1);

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
	let pct = 0, settle = null, timer = 0, slowShown = false, detailed = false;
	const tick = () => {
		const s = (performance.now() - t0) / 1000;
		if (settle) pct = Math.max(pct, settle.from + (settle.to - settle.from) * (1 - Math.exp(-(s - settle.at) / 14)));
		$("boot-bar").style.width = `${pct.toFixed(1)}%`;
		$("boot-time").textContent = `${Math.floor(s)}s`;
		if (s > 120 && !slowShown && !detailed && !boot.hidden) {
			slowShown = true;
			$("boot-stage").textContent = "Taking longer than usual. A slower computer can need a few minutes.";
		}
	};
	timer = setInterval(tick, 250);
	return {
		/** A boot stage; `to`: creep toward this percentage while it lasts. */
		stage(text, at, to = at) {
			$("boot-stage").textContent = text;
			pct = Math.max(pct, at);
			settle = to > at ? { from: at, to, at: (performance.now() - t0) / 1000 } : null;
			tick();
		},
		/** Boot progress from the guest. Replaces the generic "still working" line. */
		detail(text) {
			detailed = true;
			$("boot-stage").textContent = text;
		},
		ready() {
			if (boot.hidden) return;
			pct = 100;
			tick();
			clearInterval(timer);
			document.documentElement.classList.add("settled");
			boot.classList.add("fading");
			setTimeout(() => { boot.hidden = true; }, 650);
			$("screen-box").focus({ preventScroll: true });
		},
		error(title, text) {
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

const SCRIPTS = ["android-chroot.sh", "android-ns.sh", "android-init.sh", "android-boot.sh", "android-hwc.sh", "android-gfx.sh", "android-vintf.sh", "android-crash.sh",
	"android-net.sh", "android-timeline.sh", "android-install.sh", "android-webview.sh", "android-kernel-config.gz",
	"install-webview.apk.gz"];
// kwinput.touch=1: the tablet is a touchscreen (BTN_TOUCH, INPUT_PROP_DIRECT)
const CMDLINE = "console=hvc0 rdinit=/init kw.user=root printk.devkmsg=on log_buf_len=16M " +
	"selinux_permissive kwinput.touch=1";

// Esc is Android's Back key (Generic.kl: 158); Android draws its own
// navigation bar
const KEY_BACK = 158;

/** Pointer on the canvas -> the touchscreen; keys -> the keyboard. */
function wireInput(vm, canvas) {
	const ev = () => vm.evdev;
	const at = (e) => {
		const r = canvas.getBoundingClientRect();
		return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
	};
	let down = false;
	canvas.addEventListener("pointerdown", (e) => {
		canvas.setPointerCapture(e.pointerId);
		down = true;
		ev()?.moveTo(...at(e));
		ev()?.tabletButton(BTN_LEFT, true);
		e.preventDefault();
	});
	canvas.addEventListener("pointermove", (e) => {
		if (down) ev()?.moveTo(...at(e));
	});
	const up = (e) => {
		if (!down) return;
		down = false;
		ev()?.moveTo(...at(e));
		ev()?.tabletButton(BTN_LEFT, false);
	};
	canvas.addEventListener("pointerup", up);
	canvas.addEventListener("pointercancel", up);
	canvas.addEventListener("wheel", (e) => {
		ev()?.tabletWheel(e.deltaY < 0 ? 1 : -1);
		e.preventDefault();
	}, { passive: false });
	const keys = { Escape: KEY_BACK };
	const devtoolsKeys = ["KeyI", "KeyJ", "KeyC", "KeyK"];
	const browserShortcut = (e) => e.metaKey || e.code === "F12" || (e.ctrlKey && e.shiftKey && devtoolsKeys.includes(e.code));
	const held = new Set();
	for (const [type, isDown] of /** @type {const} */ ([["keydown", true], ["keyup", false]])) {
		addEventListener(type, (e) => {
			const code = keys[e.code] ?? domCodeToLinux(e.code);
			if (code === undefined) return;
			if (isDown ? browserShortcut(e) : !held.has(code)) return;
			if (isDown) held.add(code);
			else held.delete(code);
			ev()?.key(code, isDown);
			e.preventDefault();
		});
	}
	addEventListener("blur", () => {
		for (const code of held) ev()?.key(code, false);
		held.clear();
	});
}

/**
 * APK install: drop .apk files on the page (or pick them with the button).
 * Each is copied into Android's /data/local/tmp in pieces and installed with
 * its package manager (android-install.sh); the result shows on the screen.
 */
function wireApkInstall(exec, box, ready) {
	const drop = document.getElementById("drop");
	const status = document.getElementById("apk-status");
	const picks = ["apk-pick", "apk-fab"].map((id) => document.getElementById(id)).filter(Boolean);
	const input = /** @type {HTMLInputElement} */ (document.getElementById("apk-file"));
	let hideTimer = 0;
	const say = (msg, sticky = false) => {
		status.textContent = msg;
		status.classList.add("on");
		clearTimeout(hideTimer);
		if (!sticky) hideTimer = setTimeout(() => status.classList.remove("on"), 6000);
		log(`apk: ${msg}`);
	};
	const CHUNK = 8 << 20;
	let queue = Promise.resolve();
	const install = async (file, { webview = false } = {}) => {
		// .apk, or a bundle of a base APK and its splits: .apkm (APKMirror),
		// .xapk (APKPure), .apks (SAI, bundletool)
		const ext = /\.(apk|apkm|xapk|apks)$/i.exec(file.name)?.[1].toLowerCase();
		if (!ext) return say(`${file.name}: not an Android app (.apk, .apkm, .xapk or .apks)`);
		const path = `/android/data/local/tmp/install-${Date.now()}.${ext}`;
		// The package manager takes apps once Android has started
		let started = false;
		await Promise.race([ready, new Promise((r) => setTimeout(r, 300))]).then(() => { started = true; });
		if (!started || !ready.done) {
			say(`${file.name}: waiting for Android to finish starting…`, true);
			await ready;
		}
		const mb = (file.size / 1048576).toFixed(1);
		try {
			let r = await exec(`mkdir -p /android/data/local/tmp && : > ${path}`);
			if (r.exitCode !== 0) return say(`${file.name}: cannot copy (${r.stderr || r.exitCode})`);
			for (let off = 0; off < file.size; off += CHUNK) {
				say(`Copying ${file.name}: ${Math.min(100, Math.round(((off + CHUNK) / file.size) * 100))}% of ${mb} MB`, true);
				const piece = new Uint8Array(await file.slice(off, off + CHUNK).arrayBuffer());
				r = await exec(`cat >> ${path}`, { input: piece });
				if (r.exitCode !== 0) return say(`${file.name}: copy failed (${r.stderr || r.exitCode})`);
			}
			say(`Installing ${file.name}…`, true);
			r = await exec(`/mnt/host/android-install.sh ${path}${webview ? " webview" : ""}`);
			const out = String(r.stdout || r.stderr || "").trim();
			if (r.exitCode === 0) return say(`Installed ${file.name}`);
			const why = /INSTALL_FAILED_NO_MATCHING_ABIS/.test(out)
				? "this download has no 64-bit ARM (arm64-v8a) code, and this Android runs 64-bit apps only. Look for an arm64-v8a variant of the app"
				: out || `exit ${r.exitCode}`;
			say(`${file.name}: not installed: ${why}`);
		} catch (e) {
			say(`${file.name}: ${e?.message || e}`);
		}
	};
	const enqueue = (files) => {
		for (const f of files) queue = queue.then(() => install(f));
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
	enqueue.install = install;
	enqueue.say = say;
	return enqueue;
}

/**
 * WebView is not in the system image (it is ~170 MiB). A tiny "Install
 * WebView" app is; tapping it downloads the APK through the service worker
 * and installs it as com.android.webview.
 */
async function downloadWebviewApk(onProgress) {
	const m = await fetch("./img/webview.json", { cache: "no-cache" }).then((r) => {
		if (!r.ok) throw new Error(`webview.json: HTTP ${r.status}`);
		return r.json();
	});
	const out = new Uint8Array(m.size);
	const CHUNK = 8 << 20;
	for (let off = 0; off < m.size; off += CHUNK) {
		const end = Math.min(off + CHUNK, m.size) - 1;
		onProgress?.(off, m.size);
		const r = await fetch("./img/webview.img", { headers: { Range: `bytes=${off}-${end}` } });
		if (!r.ok) throw new Error(`webview: HTTP ${r.status}`);
		const piece = new Uint8Array(await r.arrayBuffer());
		out.set(piece, off);
	}
	onProgress?.(m.size, m.size);
	return new File([out], "webview.apk");
}

function wireOnDemandWebView(exec, ready, apk) {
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
			await exec("/mnt/host/android-webview.sh enable").catch(() => {});
			return;
		}
		if (st !== "request") return;
		busy = true;
		try {
			await exec("/mnt/host/android-webview.sh home").catch(() => {});
			apk.say("Downloading WebView…", true);
			const file = await downloadWebviewApk((n, d) => {
				apk.say(`Downloading WebView: ${Math.min(100, Math.round((n / d) * 100))}% of ${(d / 1048576).toFixed(0)} MB`, true);
			});
			await apk.install(file, { webview: true });
			const after = await exec("/mnt/host/android-webview.sh enable").catch(() => null);
			log(`webview: ${String(after?.stdout || "").trim().slice(0, 400)}`);
			apk.say("WebView is installed");
		} catch (e) {
			apk.say(`WebView: ${e?.message || e}`);
		} finally {
			busy = false;
		}
	};
	ready.then(async () => {
		if (!["idle", "request"].includes(await status())) return;
		// The launcher deletes the icon if the stub is not installed yet, and
		// it will not notice a row written while it is on screen. Retry until
		// PackageManager has the app; pin() then restarts the launcher.
		let tries = 0;
		const place = async () => {
			tries++;
			const r = await exec("/mnt/host/android-webview.sh pin").catch((e) => ({ stdout: "", stderr: String(e?.message || e) }));
			const out = String(r?.stdout || r?.stderr || "").trim();
			log(`webview pin: ${out || "no reply"}`);
			if (out.startsWith("wait") && tries < 12) setTimeout(place, 5000);
		};
		place();
		timer = setInterval(() => { tick(); }, 1500);
		tick();
	});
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
			wasm: "./wland/wland.wasm",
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
const DATA = { name: "redroid16-data", version: "preboot-3", earlier: /** @type {string[]} */ ([]), template: "./data-redroid16-preboot-3.kwsparse.gz", size: 4 * 1024 ** 3 };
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

async function dataDisk(hosted) {
	// data=idb (tests): IndexedDB even where OPFS works
	const backend = q.get("data") !== "idb" && (await opfsAvailable().catch(() => false)) ? "opfs" : "idb";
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
		["./kernel.wasm", "run/kernel.wasm"],
		["./base.cpio", "run/base.cpio"],
		["./system.img", "run/system.img"],
		["./vendor.img", "run/vendor.img"],
		[DATA.template, `run/${DATA.template.replace(/^\.\//, "")}`],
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
	const hosted = await fetch("./img/system.json", { cache: "no-cache" }).then((r) => r.ok).catch(() => false);
	if (!hosted) return { system: "./system.img", vendor: "./vendor.img", distro: DISTRO, hosted: false };
	if (!("serviceWorker" in navigator))
		throw new Error("This browser does not allow service workers here (a private window?), which the page needs to read Android's disk images.");
	await navigator.serviceWorker.register("./sw.js", { scope: "./" });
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
	return { system: "./img/system.img", vendor: "./img/vendor.img", distro: "./img/alpine.img", hosted: true };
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
const CPU_DEFAULT = 4, MEM_DEFAULT = 2048, NET_DEFAULT = "1";
function guestCpus() {
	const n = Number(q.get("cpus"));
	return Number.isFinite(n) && n > 0 ? n : CPU_DEFAULT;
}
function guestMem() {
	const n = Number(q.get("mem"));
	return Number.isFinite(n) && n > 0 ? n : MEM_DEFAULT;
}
function guestNet() {
	return q.get("net") === "0" ? "0" : NET_DEFAULT;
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
			const u = new URL(location.href);
			if (String(v) === String(fallback)) u.searchParams.delete(param);
			else u.searchParams.set(param, v);
			location.assign(u);
		});
	}
}
const canonical = new URL(location.href);
for (const [param, value] of Object.entries(screenQuery(screenSize))) {
	if (value === q.get(param)) continue;
	if (value === null) canonical.searchParams.delete(param);
	else canonical.searchParams.set(param, value);
}
if (canonical.href !== location.href) history.replaceState(history.state, "", canonical);
const screenCanvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById("screen"));
if (screenCanvas) [screenCanvas.width, screenCanvas.height] = [screenSize.width, screenSize.height];
wireChoiceChip("chip-cpu", "cpus", guestCpus(), CPU_DEFAULT);
wireChoiceChip("chip-mem", "mem", guestMem(), MEM_DEFAULT);
wireChoiceChip("chip-net", "net", guestNet(), NET_DEFAULT);
wireChoiceChip("chip-screen", "screen", screenSize.id, SCREEN_DEFAULT);
wireChoiceChip("chip-px", "px", screenSize.exact ? "exact" : "scaled", PX_DEFAULT);
if (screenSize.custom) {
	document.getElementById("chip-px").hidden = true;
	const pxCustom = document.getElementById("px-custom");
	pxCustom.textContent = `${screenSize.width}×${screenSize.height} at ${screenSize.dpi} dpi, from the link`;
	pxCustom.hidden = false;
}

async function main() {
	const cpus = guestCpus(), mem = guestMem();
	// What this browser lacks for Android here, said plainly
	if (!crossOriginIsolated || typeof SharedArrayBuffer === "undefined")
		return ui.error("This browser can't run it", "Android needs shared memory between threads (cross-origin isolation), which this browser or page does not allow. Try a current Chrome, Edge, Firefox or Safari.");
	if (!document.createElement("canvas").getContext("webgl2"))
		return ui.error("No WebGL 2", "Android's graphics run on WebGL 2, which this browser has turned off or does not have. Check that hardware acceleration is on.");
	ui.stage("Preparing storage…", 3);
	const useWayland = q.get("wayland") !== "0";
	log(`isolated=${crossOriginIsolated} cpus=${cpus} mem=${mem}MiB net=${guestNet() === "1" ? "on" : "off"} screen=${screenSize.width}x${screenSize.height}@${screenSize.dpi} wayland=${useWayland}`);
	const abs = (p) => new URL(p, location.href).href;
	const img = await imageUrls();
	if (!img.hosted) {
		const missing = await missingLocalFiles();
		if (missing.length) {
			log(`missing ${missing.join(", ")}`);
			ui.error("Images are not built",
				`These files are not in this checkout: ${missing.join(", ")}. Alpine is pnpm run fetch-alpine. The kernel and the Android images are built, as docker/README.md describes, and copied into run/. Then reload.`);
			return;
		}
	}
	if (!(await lockData())) {
		log("already running in another tab");
		ui.error("Already open in another tab", "Android is running in another tab or window of this site. Close it, then reload this page.");
		return;
	}
	// eth0: the SDK's user-mode network (DHCP 10.0.2.15, DNS). Its TCP goes
	// through the Wisp relay at /wisp/: cloudflare/worker.js on the site,
	// scripts/wisp-node.mjs on the local servers.
	const wss = location.protocol === "https:" ? "wss" : "ws";
	const wispTok = /** @type {HTMLMetaElement | null} */ (document.querySelector("meta[name=undroid-wisp]"))?.content;
	const hostedWisp = `${wss}://${location.host}/wisp/${wispTok ? `?t=${encodeURIComponent(wispTok)}` : ""}`;
	const relay = guestNet() === "0" ? null : hostedWisp;
	// Resolved when Android's boot has completed (the ready check below)
	let markReady;
	const androidReady = /** @type {Promise<void> & { done?: boolean }} */ (new Promise((r) => { markReady = r; }));
	androidReady.then(() => { androidReady.done = true; });
	// Install works from the start: files picked or dropped early wait for
	// Android, with a message on the screen
	let markExec;
	const execReady = new Promise((r) => { markExec = r; });
	const execLater = (cmd, opts) => execReady.then((run) => run(cmd, opts));
	const installApks = wireApkInstall(execLater, document.getElementById("screen-box"), androidReady);
	for (const id of ["apk-pick", "apk-fab"]) {
		const el = /** @type {HTMLButtonElement | null} */ (document.getElementById(id));
		if (el) el.disabled = false;
	}
	ui.stage("Starting the Linux kernel…", 8);
	const vm = await createKernel({
		kernel: "./kernel.wasm",
		initrd: "./base.cpio",
		cmdline: CMDLINE,
		distro: img.distro,
		disks: [
			{ kind: "http", url: abs(img.system), readOnly: true },
			{ kind: "http", url: abs(img.vendor), readOnly: true },
			await dataDisk(img.hosted),
		],
		cpus,
		memoryMiB: mem,
		// CPU threads block (memory.atomic.wait32), which the page's main
		// thread may not: the kernel runs in a worker (virtio-gpu there,
		// its virgl renderer here)
		worker: true,
		gl: true,
		gpu: true,
		shm: useWayland,
		display: { width: screenSize.width, height: screenSize.height },
		...(relay ? { net: { kind: "net", backend: { kind: "wisp", servers: relay } } } : {}),
		log: (m) => log(`kernel: ${m}`),
	});
	log(`booted (transport ${vm.transport})`);
	ui.stage("Starting the Linux kernel…", 14);
	const box = document.getElementById("screen-box");
	const canvas = document.getElementById("screen");
	const stage = document.getElementById("wl-stage");
	let wl = { active: false, commits: 0, gpuCommits: 0, gpuImages: 0, shmReads: 0, activeWin: null };
	const st = paint(vm, canvas, () => wl.active);
	if (useWayland) wl = attachWayland(vm, box, stage, canvas, (active) => { if (!active) st.kick(); });
	wireInput(vm, box);
	void autotaps(vm);
	// The app flushes the guest's disks on quit and when hidden (KW.sync()).
	window.KW = { started: true, sync: (opts) => vm.sync(opts), stats: () => vm.stats(), wayland: () => ({ ...wl, activeWin: !!wl.activeWin }) };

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
	// The bring-up scripts into the guest, then Android's init in the background.
	for (const name of SCRIPTS) {
		const res = await fetch(`./scripts/${name}`);
		const input = name.endsWith(".gz") ? new Uint8Array(await res.arrayBuffer()) : await res.text();
		const r = await exec(`mkdir -p /mnt/host && cat > /mnt/host/${name} && chmod 755 /mnt/host/${name}`, { input });
		if (r.exitCode !== 0) log(`copy ${name}: exit ${r.exitCode} ${r.stderr}`);
	}
	wireOnDemandWebView(exec, androidReady, installApks);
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
	ui.stage("Starting system services…", 20, 92);
	// Ready: Android says its boot completed (then a moment for the launcher to draw).
	// One probe at a time. The old 2s poll started a new shell even when the last
	// getprop was still running, and the page logged nothing until this flipped.
	const PROBE_SECONDS = 15;
	const probeCmd = "IPID=$(ps -o pid,args | awk '$2 == \"/system/bin/init\" && $3 == \"second_stage\" {print $1; exit}'); " +
		"if [ -z \"$IPID\" ]; then echo NOINIT; exit 0; fi; " +
		"P=\"timeout 8 nsenter -t $IPID -m -p -u -r -w /system/bin/getprop\"; " +
		`end=$(($(cut -d. -f1 /proc/uptime) + ${PROBE_SECONDS})); ` +
		`while [ "$(cut -d. -f1 /proc/uptime)" -lt "$end" ] && [ "$($P sys.boot_completed)" != 1 ]; do sleep 1; done; ` +
		"$P | grep -E '^\\[(sys\\.boot_completed|init\\.svc\\.(zygote|system_server|surfaceflinger|bootanim))\\]:'";
	const screenProbeCmd = "IPID=$(ps -o pid,args | awk '$2 == \"/system/bin/init\" && $3 == \"second_stage\" {print $1; exit}'); " +
		"W=\"timeout 8 nsenter -t $IPID -m -p -u -r -w /system/bin/cmd window\"; $W size; $W density";
	const watchBoot = async () => {
		if (androidReady.done) return;
		let text;
		try {
			const r = await exec(probeCmd, { timeout: 20_000 });
			text = String(r?.stdout || "");
		} catch (e) {
			log(`boot: probe failed (${e?.message || e}); ${fmtStats()}`);
			if (!androidReady.done) setTimeout(watchBoot, 10_000);
			return;
		}
		const props = {};
		for (const line of text.split("\n")) {
			const m = /^\[([^\]]+)\]: \[([^\]]*)\]/.exec(line.trim());
			if (m) props[m[1]] = m[2];
		}
		const svc = (n) => props[`init.svc.${n}`] || "down";
		if (props["sys.boot_completed"] === "1") {
			log("Android is ready (boot completed)");
			markReady();
			exec(screenProbeCmd, { timeout: 20_000 })
				.then((r) => log(`screen: ${describeScreenProbe(r)}`))
				.catch((e) => log(`screen: probe failed (${e?.message || e})`));
			// nettest=1 (tests): Android's network report into the page's log
			if (q.get("nettest")) setTimeout(() => exec("NET_LOG=6 /mnt/host/android-net.sh")
				.then((r) => log(`nettest:\n${r.stdout}${r.stderr}`)), Number(q.get("nettest")) * 1000 || 20_000);
			// timeline=S (tests): Android's boot timeline into the page's log, S seconds after boot
			if (q.get("timeline")) setTimeout(() => exec("/mnt/host/android-timeline.sh")
				.then((r) => log(`timeline:\n${r.stdout}${r.stderr}`)), Number(q.get("timeline")) * 1000 || 5_000);
			ui.stage("Almost there…", 96);
			setTimeout(() => ui.ready(), 1500);
			return;
		}
		const noinit = text.includes("NOINIT");
		if (!text.trim()) log(`boot: no status yet; ${fmtStats()}`);
		else {
			if (noinit) ui.detail("Starting Android…");
			else if (svc("system_server") === "running") ui.detail("Starting the home screen…");
			else if (svc("zygote") === "running" || svc("surfaceflinger") === "running") ui.detail("Starting system services…");
			log(`boot: ${noinit ? "init not up yet" : `zygote=${svc("zygote")} system_server=${svc("system_server")} surfaceflinger=${svc("surfaceflinger")} bootanim=${svc("bootanim")}`}; ${fmtStats()}`);
		}
		if (!androidReady.done) setTimeout(watchBoot, noinit ? 2_000 : text.trim() ? 0 : 10_000);
	};
	setTimeout(watchBoot, 8_000);
	const wait = Number(q.get("wait") || 1800);
	exec(`LOG_LINES=1 ANDROID_WAYLAND=${useWayland ? 1 : 0} REDROID_DPI=${screenSize.dpi} /mnt/host/android-init.sh ${wait} > /tmp/init-report.txt 2>&1`)
		.then((r) => log(`android-init.sh ended: exit ${r.exitCode}`)).catch((e) => log(`init: ${e}`));
	vm.gl?.ready?.then((r) => log(`GL renderer: ${r}`)).catch((e) => log(`GL: ${e}`));
}

// idle=1: draw the page and do not boot
if (q.get("idle") === "1") log("idle: not booting");
else main().catch((e) => {
	log(`error: ${e?.stack || e}`);
	ui.error("Android could not start", String(e?.message || e));
});
