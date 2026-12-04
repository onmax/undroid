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
		focus: () => { canvas.focused = true; },
		focused: false,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
	};
	const win = { addEventListener: (type, fn) => { onWindow[type] = fn; } };
	const evdev = {
		moveTo: (x, y) => calls.push(["move", x, y]),
		tabletButton: (_, down) => calls.push(["button", down]),
		tabletWheel: (n) => calls.push(["wheel", n]),
		key: (code, down) => calls.push(["key", code, down]),
	};
	wireInput({ evdev }, canvas, { win, domCodeToLinux: (c) => LINUX[c], BTN_LEFT });
	const event = (init) => ({ prevented: false, preventDefault() { this.prevented = true; }, ...init });
	const take = () => calls.splice(0);
	return { canvas, onCanvas, onWindow, event, take };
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
