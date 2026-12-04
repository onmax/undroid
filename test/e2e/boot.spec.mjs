import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { IMAGES } from "../../web/files.js";

const haveImages = IMAGES.every((f) => existsSync(new URL(`../../run/${f}`, import.meta.url)));

function watchErrors(page) {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	return errors;
}

test("draws the page without booting", async ({ page }) => {
	const errors = watchErrors(page);
	await page.goto("/?idle=1");
	await expect(page.locator("#log")).toContainText("idle: not booting");
	expect(errors).toEqual([]);
});

test("screen chips follow the URL", async ({ page }) => {
	await page.goto("/?idle=1&screen=360x800");
	await expect(page.locator('#chip-screen [data-screen="360x800"]')).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator('#chip-px [data-px="scaled"]')).toHaveAttribute("aria-pressed", "true");
	const box = await page.locator("#screen-box").boundingBox();
	expect(box.width / box.height).toBeCloseTo(540 / 1200, 2);
});

test("the screen options say their size, from the presets", async ({ page }) => {
	await page.goto("/?idle=1");
	await expect(page.locator('#chip-screen [data-screen="411x914"]')).toHaveAttribute("title", "411×914 dp: 540×1200 at 210 dpi, or 1080×2400 at 420 dpi exact");
	await expect(page.locator('#chip-screen [data-screen="360x640"]')).toHaveAttribute("title", /\(default\)$/);
});

test("a custom screen size shows in the panel", async ({ page }) => {
	await page.goto("/?idle=1&screen=1080x2340@450");
	await expect(page.locator('#chip-screen [aria-pressed="true"]')).toHaveCount(0);
	await expect(page.locator("#chip-px")).toBeHidden();
	await expect(page.locator("#px-custom")).toHaveText("1080×2340 at 450 dpi, from the link");
	const box = await page.locator("#screen-box").boundingBox();
	expect(box.width / box.height).toBeCloseTo(1080 / 2340, 2);
	await page.locator('#chip-screen [data-screen="360x800"]').click();
	await expect(page).toHaveURL(/[?&]screen=360x800(&|$)/);
	await expect(page.locator("#chip-px")).toBeVisible();
	await expect(page.locator("#px-custom")).toBeHidden();
});

test("a custom size equal to a preset shows as that preset", async ({ page }) => {
	await page.goto("/?idle=1&screen=1080x2400@420");
	await expect(page.locator('#chip-screen [data-screen="411x914"]')).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator('#chip-px [data-px="exact"]')).toHaveAttribute("aria-pressed", "true");
	await expect(page).toHaveURL(/\?idle=1&screen=411x914&px=exact$/);
	await page.goto("/?idle=1&screen=540x960@240");
	await expect(page.locator('#chip-screen [data-screen="360x640"]')).toHaveAttribute("aria-pressed", "true");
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
	await page.locator('#chip-screen [data-screen="411x914"]').click();
	await expect(page).toHaveURL(/[?&]screen=411x914/);
	await page.locator('#chip-screen [data-screen="360x640"]').click();
	await expect(page).not.toHaveURL(/screen=/);
});

test("a tall screen fits a narrow window", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/?idle=1&screen=411x914");
	expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.goto("/?idle=1&screen=1080x2340@450");
	expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
	for (const width of [320, 360, 390]) {
		await page.setViewportSize({ width, height: 800 });
		expect(await page.evaluate(() => document.scrollingElement.scrollWidth), `page at ${width} px`).toBeLessThanOrEqual(width);
		const overhang = await page.evaluate(() => {
			const edge = document.querySelector(".machine").getBoundingClientRect().right;
			return Math.max(...[...document.querySelectorAll(".machine .seg")].map((e) => e.getBoundingClientRect().right - edge));
		});
		expect(overhang, `settings past the panel at ${width} px`).toBeLessThanOrEqual(0);
	}
});

test("boots Android to boot_completed", async ({ page }) => {
	test.skip(!haveImages, `needs ${IMAGES.join(", ")} in run/`);
	test.setTimeout(600_000);
	const errors = watchErrors(page);
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	expect(errors).toEqual([]);
	const tabOnChip = await page.evaluate(() => {
		/** @type {HTMLElement} */ (document.querySelector("#chip-cpu button")).focus();
		const down = new KeyboardEvent("keydown", { code: "Tab", cancelable: true });
		dispatchEvent(down);
		dispatchEvent(new KeyboardEvent("keyup", { code: "Tab", cancelable: true }));
		return down.defaultPrevented;
	});
	expect(tabOnChip, "Tab on a page button stays the page's").toBe(false);
	await page.locator("#screen-box").focus();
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
});

test("boots Android at a chosen screen size", async ({ page }) => {
	test.skip(!haveImages, `needs ${IMAGES.join(", ")} in run/`);
	test.setTimeout(600_000);
	const errors = watchErrors(page);
	await page.goto("/?screen=411x914");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	await expect(page.locator("#log")).toContainText("screen: Physical size: 540x1200; Physical density: 210", { timeout: 60_000 });
	expect(errors).toEqual([]);
});
