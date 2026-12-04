import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The guest scripts run under Alpine's busybox ash.
const busybox = spawnSync("busybox", ["true"]).error ? undefined : "busybox";
const opts = { skip: busybox ? false : "busybox is not installed (sudo apt-get install busybox)" };

const docker = (name) => new URL(`../../docker/${name}`, import.meta.url).pathname;
const ash = (script, env = {}) => spawnSync("busybox", ["ash", "-c", script], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
const lines = (text) => text.split("\n").filter(Boolean);

const BUNDLETOOL = [
	"d/splits/base-master.apk",
	"d/splits/base-arm64_v8a.apk",
	"d/splits/base-armeabi_v7a.apk",
	"d/splits/base-x86_64.apk",
	"d/standalones/standalone-armeabi_v7a_hdpi.apk",
];

const select = (names) => spawnSync("busybox", ["ash", "-c", `. ${docker("android-install.sh")}; select_apks`], {
	input: names.join("\n"),
	encoding: "utf8",
	env: { PATH: process.env.PATH, ANDROID_INSTALL_SOURCE_ONLY: "1" },
});

const cases = [
	["APKMirror .apkm keeps base and arm64 splits", ["d/base.apk", "d/split_config.arm64_v8a.apk", "d/split_config.armeabi_v7a.apk", "d/split_config.en.apk"], 0, ["d/base.apk", "d/split_config.arm64_v8a.apk", "d/split_config.en.apk"]],
	["bundletool .apks drops other ABIs and standalones/", BUNDLETOOL, 0, ["d/splits/base-master.apk", "d/splits/base-arm64_v8a.apk"]],
	["a 32-bit-only bundletool bundle has no matching ABI", ["d/splits/base-master.apk", "d/splits/base-armeabi_v7a.apk"], 1, []],
	["a bundle without ABI splits installs whole", ["d/base.apk", "d/config.xxhdpi.apk"], 0, ["d/base.apk", "d/config.xxhdpi.apk"]],
	["a name with a space stays one entry", ["d/My App.apk", "d/split_config.arm64_v8a.apk"], 0, ["d/My App.apk", "d/split_config.arm64_v8a.apk"]],
];
for (const [name, input, status, want] of cases) {
	test(`android-install.sh select_apks: ${name}`, opts, () => {
		const r = select(input);
		assert.equal(r.status, status, r.stderr);
		assert.deepEqual(lines(r.stdout), want);
	});
}
