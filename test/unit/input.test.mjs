import { test } from "node:test";
import assert from "node:assert/strict";
import { wireInput, KEY_BACK } from "../../web/input.js";

const BTN_LEFT = 0x110;
const LINUX = { Tab: 15, Enter: 28, Space: 57, F5: 63, KeyR: 19, KeyA: 30 };

/** A fake canvas, window and evdev: what wireInput listens to, and the calls it makes. */
function setup() {
	const calls = [];
	const onCanvas = {}, onWindow = {};
	const canvas = {
		addEventListener: (type, fn) => { onCanvas[type] = fn; },
		setPointerCapture: () => {},
		focus: () => {},
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
	};
	const win = { document: { activeElement: /** @type {any} */ (canvas) }, addEventListener: (type, fn) => { onWindow[type] = fn; } };
	const evdev = {
		moveTo: (x, y) => calls.push(["move", x, y]),
		tabletButton: (_, down) => calls.push(["button", down]),
		tabletWheel: (n) => calls.push(["wheel", n]),
		key: (code, down) => calls.push(["key", code, down]),
	};
	wireInput({ evdev }, canvas, { win, domCodeToLinux: (c) => LINUX[c], BTN_LEFT });
	const event = (init) => ({ prevented: false, preventDefault() { this.prevented = true; }, ...init });
	const take = () => calls.splice(0);
	return { win, canvas, onCanvas, onWindow, event, take };
}

test("a tap is a touch down and up at the pointer", () => {
	const { onCanvas, event, take } = setup();
	onCanvas.pointerdown(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	onCanvas.pointerup(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	assert.deepEqual(take(), [["move", 0.2, 0.5], ["button", true], ["move", 0.2, 0.5], ["button", false]]);
});

test("Escape is Android's Back", () => {
	const { onWindow, event, take } = setup();
	onWindow.keydown(event({ code: "Escape" }));
	onWindow.keyup(event({ code: "Escape" }));
	assert.deepEqual(take(), [["key", KEY_BACK, true], ["key", KEY_BACK, false]]);
});

test("keys held when the window loses focus are released", () => {
	const { onWindow, event, take } = setup();
	onWindow.keydown(event({ code: "KeyA" }));
	take();
	onWindow.blur();
	onWindow.keyup(event({ code: "KeyA" }));
	assert.deepEqual(take(), [["key", 30, false]]);
});

test("keys on a page button stay the page's: not forwarded, not prevented", () => {
	const { win, onWindow, event, take } = setup();
	win.document.activeElement = { id: "apk-pick" };
	for (const init of [{ code: "Tab" }, { code: "Enter" }, { code: "F5" }, { code: "KeyR", ctrlKey: true }]) {
		const down = event(init), up = event(init);
		onWindow.keydown(down);
		onWindow.keyup(up);
		assert.equal(down.prevented, false, `${init.code} down`);
		assert.equal(up.prevented, false, `${init.code} up`);
	}
	assert.deepEqual(take(), []);
});

test("a tap on the screen gives it focus, and Escape then works", () => {
	const { win, canvas, onCanvas, onWindow, event, take } = setup();
	win.document.activeElement = { id: "apk-pick" };
	canvas.focus = () => { win.document.activeElement = canvas; };
	onCanvas.pointerdown(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	onCanvas.pointerup(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	take();
	onWindow.keydown(event({ code: "Escape" }));
	assert.deepEqual(take(), [["key", KEY_BACK, true]]);
});

test("a key-up of a press the guest saw is forwarded after focus moved on", () => {
	const { win, onWindow, event, take } = setup();
	onWindow.keydown(event({ code: "Space" }));
	win.document.activeElement = { id: "apk-pick" };
	const up = event({ code: "Space" });
	onWindow.keyup(up);
	assert.deepEqual(take(), [["key", 57, true], ["key", 57, false]]);
	assert.equal(up.prevented, true);
});

test("a horizontal swipe does not scroll", () => {
	const { onCanvas, event, take } = setup();
	onCanvas.wheel(event({ deltaX: 40, deltaY: 0, deltaMode: 0 }));
	assert.deepEqual(take(), []);
});

test("wheel: a notch is 100 px, the rest is kept for the next event", () => {
	const { onCanvas, event, take } = setup();
	const wheel = (deltaY, deltaMode = 0) => onCanvas.wheel(event({ deltaY, deltaMode }));
	wheel(-40);
	wheel(-40);
	assert.deepEqual(take(), []);
	wheel(-40);
	assert.deepEqual(take(), [["wheel", 1]]);
	wheel(120);
	assert.deepEqual(take(), [["wheel", -1]]);
});

test("wheel: a trackpad flick is a few notches, not one per event", () => {
	const { onCanvas, event, take } = setup();
	for (let i = 0; i < 60; i++) onCanvas.wheel(event({ deltaY: 10, deltaMode: 0 }));
	assert.deepEqual(take(), Array(6).fill(["wheel", -1]));
});

test("wheel: lines and pages are scaled to pixels", () => {
	const { onCanvas, event, take } = setup();
	onCanvas.wheel(event({ deltaY: 3, deltaMode: 1 }));
	assert.deepEqual(take(), []);
	onCanvas.wheel(event({ deltaY: -1, deltaMode: 2 }));
	assert.deepEqual(take(), [["wheel", 7]]);
});

test("a second finger is ignored, and lifting it does not release the first", () => {
	const { onCanvas, event, take } = setup();
	onCanvas.pointerdown(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	onCanvas.pointerdown(event({ pointerId: 2, clientX: 80, clientY: 50 }));
	onCanvas.pointermove(event({ pointerId: 2, clientX: 70, clientY: 50 }));
	onCanvas.pointerup(event({ pointerId: 2, clientX: 70, clientY: 50 }));
	assert.deepEqual(take(), [["move", 0.2, 0.5], ["button", true]]);
	onCanvas.pointerup(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	assert.deepEqual(take(), [["move", 0.2, 0.5], ["button", false]]);
});

test("lifting the first finger releases the touch, and the second does not take over", () => {
	const { onCanvas, event, take } = setup();
	onCanvas.pointerdown(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	onCanvas.pointerdown(event({ pointerId: 2, clientX: 80, clientY: 50 }));
	onCanvas.pointerup(event({ pointerId: 1, clientX: 20, clientY: 50 }));
	onCanvas.pointermove(event({ pointerId: 2, clientX: 70, clientY: 50 }));
	assert.deepEqual(take(), [["move", 0.2, 0.5], ["button", true], ["move", 0.2, 0.5], ["button", false]]);
});

test("only the primary mouse button touches", () => {
	const { onCanvas, event, take } = setup();
	onCanvas.pointerdown(event({ pointerId: 1, pointerType: "mouse", button: 2, clientX: 20, clientY: 50 }));
	onCanvas.pointerup(event({ pointerId: 1, pointerType: "mouse", button: 2, clientX: 20, clientY: 50 }));
	assert.deepEqual(take(), []);
	onCanvas.pointerdown(event({ pointerId: 1, pointerType: "mouse", button: 0, clientX: 20, clientY: 50 }));
	assert.deepEqual(take(), [["move", 0.2, 0.5], ["button", true]]);
});
