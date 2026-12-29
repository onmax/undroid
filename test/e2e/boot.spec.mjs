import { test, expect } from "@playwright/test";
import { haveImages, images, waitReady, watchErrors } from "./android-fixture.mjs";

test("draws the page without booting", async ({ page }) => {
	const errors = watchErrors(page);
	await page.goto("/?idle=1");
	await expect(page.locator("#log")).toContainText("idle: not booting");
	expect(errors).toEqual([]);
});

test("the sound switch remembers a muted phone", async ({ page }) => {
	const sound = page.locator("#chip-sound");
	await page.goto("/?idle=1");
	await expect(sound.locator("[data-sound=on]")).toHaveAttribute("aria-pressed", "true");
	await sound.locator("[data-sound=off]").click();
	await expect(sound.locator("[data-sound=off]")).toHaveAttribute("aria-pressed", "true");
	await page.reload();
	await expect(sound.locator("[data-sound=off]")).toHaveAttribute("aria-pressed", "true");
	await sound.locator("[data-sound=on]").click();
	await page.reload();
	await expect(sound.locator("[data-sound=on]")).toHaveAttribute("aria-pressed", "true");
});

test("sound=0 has no sound to switch", async ({ page }) => {
	await page.goto("/?idle=1&sound=0");
	await expect(page.locator("#chip-sound [data-sound=on]")).toBeDisabled();
	await expect(page.locator("#chip-sound [data-sound=off]")).toBeDisabled();
});

test("the screen picker follows the URL", async ({ page }) => {
	const ratio = async () => {
		const box = await page.locator("#screen-box").boundingBox();
		return box.width / box.height;
	};
	await page.goto("/?idle=1&screen=360x800");
	await expect(page.locator("#screen-pick")).toHaveValue("360x800");
	await expect(page.locator('#chip-px [data-px="scaled"]')).toHaveAttribute("aria-pressed", "true");
	expect(await ratio()).toBeCloseTo(540 / 1200, 2);
	await page.goto("/?idle=1&screen=galaxy-s26&px=exact");
	await expect(page.locator("#screen-pick")).toHaveValue("galaxy-s26");
	await expect(page.locator('#screen-pick option[value="galaxy-s26"]')).toHaveText("Galaxy S26 · 360×780 dp (est.)");
	expect(await ratio()).toBeCloseTo(1080 / 2340, 2);
	await page.goto("/?idle=1&screen=411x914");
	await expect(page.locator("#screen-pick")).toHaveValue("411x914");
});

test("a custom screen size shows in the panel", async ({ page }) => {
	await page.goto("/?idle=1&screen=1080x2340@440");
	await expect(page.locator("#screen-pick")).toHaveValue("custom");
	await expect(page.locator("#screen-pick option:checked")).toHaveText("Custom");
	await expect(page.locator("#px-custom")).toBeVisible();
	await page.getByRole("link", { name: "More settings" }).click();
	await expect(page.locator("#chip-px")).toBeHidden();
	await page.goBack();
	await expect(page.locator("#px-custom")).toHaveText("1080×2340 at 440 dpi, from the link");
	const box = await page.locator("#screen-box").boundingBox();
	expect(box.width / box.height).toBeCloseTo(1080 / 2340, 2);
	await page.locator("#screen-pick").selectOption("360x800");
	await expect(page).toHaveURL(/[?&]screen=360x800(&|$)/);
	await page.getByRole("link", { name: "More settings" }).click();
	await expect(page.locator("#chip-px")).toBeVisible();
	await expect(page.locator("#px-custom")).toBeHidden();
});

test("a custom size equal to a preset shows as that preset", async ({ page }) => {
	await page.goto("/?idle=1&screen=1080x2400@420");
	await expect(page.locator("#screen-pick")).toHaveValue("411x914");
	await expect(page.locator('#chip-px [data-px="exact"]')).toHaveAttribute("aria-pressed", "true");
	await expect(page).toHaveURL(/\?idle=1&screen=411x914&px=exact$/);
	await page.goto("/?idle=1&screen=540x960@240");
	await expect(page.locator("#screen-pick")).toHaveValue("360x640");
	await expect(page).toHaveURL(/\?idle=1$/);
});

test("the screen box has the chosen ratio before the page's script loads", async ({ page }) => {
	await page.goto("/?idle=1");
	const { promise: sdkHeld, resolve: releaseSdk } = Promise.withResolvers();
	await page.route("**/sdk/web.mjs", async (route) => { await sdkHeld; await route.continue(); });
	await page.route("**/screen.js", async (route) => { await new Promise((r) => setTimeout(r, 1000)); await route.continue(); });
	await page.goto("/?idle=1&screen=411x914", { waitUntil: "commit" });
	await expect.poll(async () => {
		const b = await page.locator("#screen-box").boundingBox();
		return b ? b.width / b.height : 0;
	}).toBeCloseTo(540 / 1200, 2);
	await expect.poll(() => page.evaluate(() => performance.getEntriesByName("first-paint").length)).toBe(1);
	const [firstPaint, screenJs] = await page.evaluate(() => [
		performance.getEntriesByName("first-paint")[0].startTime,
		/** @type {PerformanceResourceTiming[]} */ (performance.getEntriesByType("resource")).find((e) => e.name.endsWith("/screen.js"))?.responseEnd,
	]);
	expect(firstPaint, `nothing is painted before the ratio is known (first paint ${firstPaint} ms, screen.js ${screenJs} ms)`).toBeGreaterThanOrEqual(screenJs);
	releaseSdk(undefined);
});

test("picking a screen size reloads with it", async ({ page }) => {
	await page.goto("/?idle=1");
	await page.locator("#screen-pick").selectOption("pixel-11");
	await expect(page).toHaveURL(/[?&]screen=pixel-11(&|$)/);
	await expect(page.locator("#screen-pick")).toHaveValue("pixel-11");
	await page.locator("#screen-pick").selectOption("360x640");
	await expect(page).not.toHaveURL(/screen=/);
});

test("a screen picked before the page's script loads keeps the link's pixels", async ({ page }) => {
	const { promise: sdkHeld, resolve: releaseSdk } = Promise.withResolvers();
	await page.route("**/sdk/web.mjs", async (route) => { await sdkHeld; await route.continue(); });
	await page.goto("/?idle=1&screen=1080x2400@420", { waitUntil: "commit" });
	await expect(page.locator("#screen-pick")).toHaveValue("411x914");
	await page.locator("#screen-pick").selectOption("pixel-10");
	await expect(page).toHaveURL(/\?idle=1&screen=pixel-10&px=exact$/);
	releaseSdk(undefined);
});

test("a plain visit keeps the settings picked by hand, and a link with settings wins", async ({ page }) => {
	await page.goto("/?idle=1");
	await page.locator("#screen-pick").selectOption("pixel-11");
	await expect(page).toHaveURL(/screen=pixel-11/);
	await page.getByRole("link", { name: "More settings" }).click();
	await page.locator('#chip-cpu [data-cpus="2"]').click();
	await expect(page).toHaveURL(/cpus=2/);
	await page.goto("/?idle=1");
	await expect(page.locator("#screen-pick")).toHaveValue("pixel-11");
	await expect(page.locator('#chip-cpu [data-cpus="2"]')).toHaveAttribute("aria-pressed", "true");
	await page.goto("/?idle=1&screen=360x800");
	await expect(page.locator("#screen-pick")).toHaveValue("360x800");
	await expect(page.locator('#chip-cpu [data-cpus="4"]')).toHaveAttribute("aria-pressed", "true");
	await page.goto("/tv/?idle=1");
	await expect(page.locator('#chip-cpu [data-cpus="4"]')).toHaveAttribute("aria-pressed", "true");
});

test("a link that names a default keeps it over the kept settings when the page reloads", async ({ page }) => {
	const screen = page.locator("#screen-pick");
	const twoCpus = page.locator('#chip-cpu [data-cpus="2"]');
	await page.goto("/?idle=1&screen=360x640&px=scaled");
	await expect(page).toHaveURL("/?idle=1");
	await screen.selectOption("pixel-11");
	await expect(page).toHaveURL(/screen=pixel-11/);
	await page.getByRole("link", { name: "More settings" }).click();
	await twoCpus.click();
	await expect(page).toHaveURL(/cpus=2/);
	for (const setting of ["screen=360x640", "screen=540x960@240", "px=scaled", "cpus=4", "mem=2048", "net=1"]) {
		await page.goto(`/?idle=1&${setting}`);
		await page.reload();
		await expect(screen, setting).toHaveValue("360x640");
		await expect(twoCpus, setting).toHaveAttribute("aria-pressed", "false");
	}
	await page.goto("/?idle=1");
	await expect(screen).toHaveValue("pixel-11");
	await expect(twoCpus).toHaveAttribute("aria-pressed", "true");
});

test("the pixels can change on a link that gives the default screen in pixels, with settings kept", async ({ page }) => {
	await page.goto("/?idle=1");
	await page.getByRole("link", { name: "More settings" }).click();
	await page.locator('#chip-cpu [data-cpus="2"]').click();
	await expect(page).toHaveURL(/cpus=2/);
	for (const [size, px] of [["540x960@240", "exact"], ["720x1280@320", "scaled"]]) {
		const chip = page.locator(`#chip-px [data-px="${px}"]`);
		await page.goto(`/?idle=1&screen=${size}`);
		await expect(chip, size).toHaveAttribute("aria-pressed", "false");
		await page.getByRole("link", { name: "More settings" }).click();
		await chip.click();
		await expect(chip, size).toHaveAttribute("aria-pressed", "true");
		await expect(page.locator("#screen-pick")).toHaveValue("360x640");
	}
});

test("a device with 4 GB starts Android with 1 GB unless its visitor picks more", async ({ page }) => {
	await page.addInitScript(() => Object.defineProperty(navigator, "deviceMemory", { get: () => 4 }));
	const memory = page.locator('#chip-mem [aria-pressed="true"]');
	await page.goto("/?idle=1");
	await expect(memory).toHaveText("1024 MB");
	await page.getByRole("link", { name: "More settings" }).click();
	await page.locator('#chip-mem [data-mem="2048"]').click();
	await expect(memory).toHaveText("2048 MB");
});

test("a tall screen fits a narrow window", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/?idle=1&screen=411x914");
	expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.goto("/?idle=1&screen=1080x2340@440#settings");
	expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
	for (const width of [320, 360, 390]) {
		await page.setViewportSize({ width, height: 800 });
		expect(await page.evaluate(() => document.scrollingElement.scrollWidth), `page at ${width} px`).toBeLessThanOrEqual(width);
		const overhang = await page.evaluate(() => {
			const edge = document.querySelector(".machine").getBoundingClientRect().right;
			return Math.max(...[...document.querySelectorAll(".machine .seg, .machine select")].map((e) => e.getBoundingClientRect().right - edge));
		});
		expect(overhang, `settings past the panel at ${width} px`).toBeLessThanOrEqual(0);
	}
});

test("load transitions stay on the compositor, and chips animate once the page is live", async ({ page }) => {
	await page.addInitScript(() => {
		const seen = new Set();
		Object.defineProperty(window, "__loadTransitions", { value: seen });
		const poll = () => {
			for (const a of document.getAnimations()) if (a instanceof CSSTransition) seen.add(a.transitionProperty);
			if (performance.now() < 2000) requestAnimationFrame(poll);
		};
		requestAnimationFrame(poll);
	});
	await page.goto("/?idle=1");
	await page.waitForFunction(() => performance.now() > 2000);
	const atLoad = await page.evaluate(() => [.../** @type {any} */ (window).__loadTransitions]);
	expect(atLoad.filter((p) => !["transform", "opacity", "filter"].includes(p))).toEqual([]);
	await page.locator('#chip-net [aria-pressed="false"]').hover();
	await expect
		.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.transitionProperty)))
		.toContain("background-color");
});

test("the boot bar moves with transform", async ({ page }) => {
	await page.goto("/?idle=1");
	await expect.poll(() => page.locator("#boot-bar").evaluate((el) => el.style.transform)).toMatch(/^translateX\(-?\d+(\.\d)?%\)$/);
	const bar = await page.locator("#boot-bar").evaluate((el) => ({ property: getComputedStyle(el).transitionProperty, width: el.style.width }));
	expect(bar).toEqual({ property: "transform", width: "" });
});

test("the viewport lets visitors zoom", async ({ page }) => {
	await page.goto("/?idle=1");
	const content = await page.locator('meta[name="viewport"]').getAttribute("content");
	expect(content).not.toMatch(/maximum-scale|user-scalable\s*=\s*(no|0)/);
});

test.describe("on a touch screen", () => {
	test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

	test("text fields and pickers are 16px, so iOS does not zoom when one gets focus", async ({ page }) => {
		await page.goto("/?idle=1");
		expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
		const ids = ["cp-name", "cp-to", "computer-code", "screen-pick"];
		const sizes = await page.evaluate((list) => list.map((id) => getComputedStyle(document.getElementById(id)).fontSize), ids);
		expect(Object.fromEntries(ids.map((id, i) => [id, sizes[i]]))).toEqual(Object.fromEntries(ids.map((id) => [id, "16px"])));
	});
});

test("the WebGL 2 check stays off the main thread", async ({ page }) => {
	await page.addInitScript(() => {
		const calls = [];
		Object.defineProperty(window, "__webgl2Calls", { value: calls });
		const getContext = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
			if (type === "webgl2") calls.push(this.isConnected ? "connected" : "detached");
			return getContext.call(this, type, ...rest);
		};
	});
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("isolated=true");
	expect(await page.evaluate(() => /** @type {any} */ (window).__webgl2Calls)).toEqual([]);
});

function hideWorkerOffscreenCanvas() {
	const PageBlob = Blob;
	window.Blob = class extends PageBlob {
		constructor(parts = [], options = {}) {
			super(options.type === "text/javascript" ? ["delete self.OffscreenCanvas;", ...parts] : parts, options);
		}
	};
}

test("a page whose workers have no WebGL 2 uses its own", async ({ page }) => {
	await page.addInitScript(hideWorkerOffscreenCanvas);
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("isolated=true");
	await expect(page.locator("#error")).toBeHidden();
});

test("a browser with no WebGL 2 in its workers or its page is told it is missing", async ({ page }) => {
	await page.addInitScript(hideWorkerOffscreenCanvas);
	await page.addInitScript(() => Reflect.deleteProperty(window, "OffscreenCanvas"));
	await page.goto("/");
	await expect(page.locator("#error")).toBeVisible();
	await expect(page.locator("#error-title")).toHaveText("No WebGL 2");
});

test("the log names the WebGL 2 renderer", async ({ page }) => {
	await page.goto("/");
	await expect(page.locator("#log")).toContainText(/webgl2: \S/);
});

test("a browser without JSPI is told what it lacks", async ({ page }) => {
	await page.addInitScript(() => {
		Reflect.deleteProperty(WebAssembly, "Suspending");
		Reflect.deleteProperty(WebAssembly, "promising");
	});
	await page.goto("/");
	await expect(page.locator("#error")).toBeVisible();
	await expect(page.locator("#error-title")).toHaveText("This browser can't run it");
	await expect(page.locator("#error-text")).toContainText("WebAssembly stack switching (JSPI)");
});

test("boots Android to boot_completed", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	const errors = watchErrors(page);
	const template = /\/data-redroid16-.*\.kwsparse\.gz(?:\.json)?$/;
	const { promise: imageHeld, resolve: releaseImage } = Promise.withResolvers();
	const { promise: setupHeld, resolve: releaseSetup } = Promise.withResolvers();
	await page.route(template, async (route) => {
		if (route.request().method() === "GET") await imageHeld;
		await route.continue();
	});
	await page.route("**/scripts/android-chroot.sh", async (route) => {
		await setupHeld;
		await route.continue();
	});
	const boot = page.locator("#boot");
	try {
		await page.goto("/");
		await expect(boot.getByRole("heading")).toHaveText(/Downloading.*image/);
		releaseImage(undefined);
		await expect(boot.getByRole("heading")).toHaveText("Setting up Android…", { timeout: 60_000 });
	} finally {
		releaseImage(undefined);
		releaseSetup(undefined);
	}
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	await expect(boot).toBeHidden();
	expect(errors).toEqual([]);
	const keptByPage = await page.evaluate(() => [
		{ code: "F12" },
		{ code: "KeyI", metaKey: true, altKey: true },
		{ code: "KeyI", ctrlKey: true, shiftKey: true },
		{ code: "KeyA" },
	].map((init) => {
		const down = new KeyboardEvent("keydown", { cancelable: true, ...init });
		dispatchEvent(down);
		dispatchEvent(new KeyboardEvent("keyup", { cancelable: true, ...init }));
		return down.defaultPrevented;
	}));
	expect(keptByPage, "browser shortcuts reach the browser; other keys go to Android").toEqual([false, false, false, true]);
	const screenKeeps = await page.evaluate(() => {
		const box = document.getElementById("screen-box");
		const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
		box.dispatchEvent(menu);
		const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 30 });
		box.dispatchEvent(wheel);
		return [menu.defaultPrevented, wheel.defaultPrevented];
	});
	expect(screenKeeps, "the screen keeps right clicks and the wheel from the page").toEqual([true, true]);
});

test("boots Android at a chosen screen size", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	const errors = watchErrors(page);
	await page.goto("/?screen=411x914");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	await expect(page.locator("#log")).toContainText("screen: Physical size: 540x1200; Physical density: 210", { timeout: 60_000 });
	expect(errors).toEqual([]);
});

/** @param {import("@playwright/test").Page} page @param {string} after */
const afterChroot = (page, after) => page.route("**/scripts/android-chroot.sh", async (route) => {
	const response = await route.fetch();
	await route.fulfill({ response, body: `${await response.text()}\n${after}\n` });
});

test("a guest file the server does not have stops the boot", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(300_000);
	await page.route("**/scripts/android-chroot.sh", (route) => route.fulfill({ status: 404, body: "not found" }));
	await page.goto("/");
	await expect(page.locator("#error-title")).toHaveText("Android could not start", { timeout: 240_000 });
	await expect(page.locator("#error-text")).toHaveText("/scripts/android-chroot.sh: HTTP 404");
	await expect(page.locator("#boot")).toBeHidden();
});

test("the page says when Android's init is missing", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(300_000);
	await afterChroot(page, "mount -t tmpfs tmpfs /android/system/bin");
	await page.goto("/");
	await expect(page.locator("#error-title")).toHaveText("Android could not start", { timeout: 240_000 });
	await expect(page.locator("#error-text")).toHaveText("android-init.sh: no Android init at /android/system/bin/init (is system.img attached?)");
	await expect(page.locator("#boot")).toBeHidden();
});

test("the page says when Android's init ends", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(300_000);
	await afterChroot(page, "printf '#!/nowhere/sh\\n' > /tmp/broken-init && chmod 755 /tmp/broken-init && mount --bind /tmp/broken-init /android/system/bin/init");
	await page.goto("/");
	await expect(page.locator("#error-title")).toHaveText("Android could not start", { timeout: 240_000 });
	await expect(page.locator("#error-text")).toHaveText(/^android-init\.sh: Android's init ended \(exit [1-9]\d*\): \S/);
	await expect(page.locator("#boot")).toBeHidden();
});

test("the page says when Android stops after its boot", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	await page.goto("/");
	await waitReady(page);
	await page.evaluate(() => /** @type {any} */ (window).undroid.shell({ cmd: "setprop sys.powerctl reboot" }));
	await expect(page.locator("#error-title")).toHaveText("Android stopped", { timeout: 120_000 });
	await expect(page.locator("#error-text")).toHaveText(/^android-init\.sh: Android's init ended \(exit [1-9]\d*\)(: \S.*)?$/);
});
