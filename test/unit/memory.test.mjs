import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultMemory } from "../../web/memory.js";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const FIREFOX_PHONE = "Mozilla/5.0 (Android 16; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0";
const FIREFOX_TABLET = "Mozilla/5.0 (Android 16; Tablet; rv:145.0) Gecko/145.0 Firefox/145.0";
const IPAD_OR_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

test("devices with 4 GB or less get 1 GB for Android, the others 2 GB", () => {
	for (const [deviceMemory, want] of [[2, 1024], [4, 1024], [8, 2048], [32, 2048]])
		assert.equal(defaultMemory({ deviceMemory, userAgent: "" }), want, `${deviceMemory} GB`);
});

test("where the browser hides the memory, only phones count as small", () => {
	for (const userAgent of [IPHONE, FIREFOX_PHONE]) assert.equal(defaultMemory({ userAgent }), 1024, userAgent);
	for (const userAgent of [FIREFOX_TABLET, IPAD_OR_MAC]) assert.equal(defaultMemory({ userAgent }), 2048, userAgent);
});
