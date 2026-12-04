// SPDX-License-Identifier: MIT
// The page's input into Android: pointer events on the screen become the
// touchscreen (evdev tablet), the wheel becomes wheel notches, and keys become
// the keyboard. The SDK's key map and button code come in as arguments, so
// node can drive this with a fake canvas, a fake window and a fake evdev.

// Esc is Android's Back key (Generic.kl: 158); Android draws its own
// navigation bar
export const KEY_BACK = 158;

/**
 * @param {{ evdev?: any }} vm
 * @param {any} canvas the element the pointer is on
 * @param {{ win: any, domCodeToLinux: (code: string) => number | undefined, BTN_LEFT: number }} env
 */
export function wireInput(vm, canvas, { win, domCodeToLinux, BTN_LEFT }) {
	const ev = () => vm.evdev;
	const at = (e) => {
		const r = canvas.getBoundingClientRect();
		return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
	};
	// One pointer is the touchscreen's finger; the others are ignored until it lifts
	let active = null;
	canvas.addEventListener("pointerdown", (e) => {
		if (active !== null || (e.pointerType === "mouse" && e.button !== 0)) return;
		canvas.focus({ preventScroll: true });
		canvas.setPointerCapture(e.pointerId);
		active = e.pointerId;
		ev()?.moveTo(...at(e));
		ev()?.tabletButton(BTN_LEFT, true);
		e.preventDefault();
	});
	canvas.addEventListener("pointermove", (e) => {
		if (e.pointerId === active) ev()?.moveTo(...at(e));
	});
	const up = (e) => {
		if (e.pointerId !== active) return;
		active = null;
		ev()?.moveTo(...at(e));
		ev()?.tabletButton(BTN_LEFT, false);
	};
	canvas.addEventListener("pointerup", up);
	canvas.addEventListener("pointercancel", up);
	// One notch is 100 px of scroll; a line is a third of a notch, as in Firefox
	const PX_PER_NOTCH = 100, PX_PER_LINE = 33, PX_PER_PAGE = 800;
	let scrolled = 0;
	canvas.addEventListener("wheel", (e) => {
		e.preventDefault();
		scrolled += e.deltaY * [1, PX_PER_LINE, PX_PER_PAGE][e.deltaMode];
		const notches = Math.trunc(scrolled / PX_PER_NOTCH);
		if (!notches) return;
		scrolled -= notches * PX_PER_NOTCH;
		ev()?.tabletWheel(-notches);
	}, { passive: false });
	const keys = { Escape: KEY_BACK };
	const devtoolsKeys = ["KeyI", "KeyJ", "KeyC", "KeyK"];
	const browserShortcut = (e) => e.metaKey || e.code === "F12" || (e.ctrlKey && e.shiftKey && devtoolsKeys.includes(e.code));
	const held = new Set();
	for (const [type, isDown] of /** @type {const} */ ([["keydown", true], ["keyup", false]])) {
		win.addEventListener(type, (e) => {
			const code = keys[e.code] ?? domCodeToLinux(e.code);
			if (code === undefined) return;
			// Only while the screen has focus: Tab, Enter, F5 on a page button are the page's
			if (isDown ? browserShortcut(e) || win.document.activeElement !== canvas : !held.has(code)) return;
			if (isDown) held.add(code);
			else held.delete(code);
			ev()?.key(code, isDown);
			e.preventDefault();
		});
	}
	win.addEventListener("blur", () => {
		for (const code of held) ev()?.key(code, false);
		held.clear();
	});
}
