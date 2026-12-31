import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const busybox = spawnSync("busybox", ["true"]).error ? undefined : "busybox";
const opts = { skip: busybox ? false : "busybox is not installed (sudo apt-get install busybox)" };

const docker = (name) => new URL(`../../docker/${name}`, import.meta.url).pathname;
const ash = (script, input) => spawnSync("busybox", ["ash", "-c", script], { input, encoding: "utf8", env: { PATH: process.env.PATH } });
const lines = (text) => text.split("\n").filter(Boolean);
const shellFunction = (script, name) => {
	const text = readFileSync(docker(script), "utf8");
	return new RegExp(`^${name}\\(\\) \\{(?:.*\\}$|\\n[\\s\\S]*?^\\}$)`, "m").exec(text)?.[0] ?? "";
};
const installFunctions = ["apath", "select_apks", "write_splits"].map((name) => shellFunction("android-install.sh", name)).join("\n");

const BUNDLETOOL = [
	"d/splits/base-master.apk",
	"d/splits/base-arm64_v8a.apk",
	"d/splits/base-armeabi_v7a.apk",
	"d/splits/base-x86_64.apk",
	"d/standalones/standalone-armeabi_v7a_hdpi.apk",
];

const select = (names) => ash(`${installFunctions}\nselect_apks`, names.join("\n"));

test("android-install.sh defines the functions the tests cut out", () => {
	for (const name of ["apath", "select_apks", "write_splits"]) assert.ok(shellFunction("android-install.sh", name).startsWith(`${name}()`), name);
});

const cases = [
	["APKMirror .apkm keeps base and arm64 splits", ["d/base.apk", "d/split_config.arm64_v8a.apk", "d/split_config.armeabi_v7a.apk", "d/split_config.en.apk"], 0, ["d/base.apk", "d/split_config.arm64_v8a.apk", "d/split_config.en.apk"]],
	["bundletool .apks drops other ABIs and standalones/", BUNDLETOOL, 0, ["d/splits/base-master.apk", "d/splits/base-arm64_v8a.apk"]],
	["a bundletool set with only standalones/ installs its APK", ["d/standalones/standalone-arm64_v8a.apk"], 0, ["d/standalones/standalone-arm64_v8a.apk"]],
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

test("android-install.sh write_splits passes each file name as one argument", opts, (t) => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-install-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const names = ["My App.apk", "split_config.arm64_v8a.apk"];
	for (const n of names) writeFileSync(join(dir, n), "x");
	const r = ash(`${installFunctions}
		pm() { printf '%s\\n' "$*" | tr ' ' '_' >> "${dir}/log"; echo Success; }
		PM=pm
		fail() { echo "fail: $1"; exit 1; }
		write_splits 7 "$(printf '%s\\n' "${dir}/My App.apk" "${dir}/split_config.arm64_v8a.apk")"`);
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const writes = lines(readFileSync(join(dir, "log"), "utf8"));
	assert.equal(writes.length, 2, r.stdout);
	assert.match(writes[0], /_7_1-My_App\.apk_/);
	assert.match(writes[1], /_7_2-split_config\.arm64_v8a\.apk_/);
});

test("android-install.sh write_splits abandons the session when a write fails", opts, (t) => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-install-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "a.apk"), "x");
	const r = ash(`${installFunctions}
		pm() { echo "$1" >> "${dir}/log"; echo Failure; }
		PM=pm
		fail() { echo "fail: $1"; exit 1; }
		write_splits 7 "${dir}/a.apk"`);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /fail: writing a\.apk: .*Failure/s);
	assert.deepEqual(lines(readFileSync(join(dir, "log"), "utf8")), ["install-write", "install-abandon"]);
});

const stage = shellFunction("android-chroot.sh", "stage");

test("android-chroot.sh stage reports ok for a successful command with long output", opts, () => {
	assert.ok(stage.startsWith("stage()"));
	// this busybox build has no %N, which makes the timing arithmetic divide by zero
	const r = ash(`set -o pipefail\ndate() { echo 0; }\n${stage}\nstage long seq 1 200000\nstage short seq 1 5\nstage bad sh -c 'seq 1 100; exit 3'`);
	const report = lines(r.stdout).filter((l) => l.startsWith("STAGE"));
	assert.match(report[0], /^STAGE long: ok \(rc 0,/);
	assert.match(report[1], /^STAGE short: ok \(rc 0,/);
	assert.match(report[2], /^STAGE bad: FAIL \(rc 3,/);
	assert.equal(lines(r.stdout).filter((l) => /^\d+$/.test(l)).length, 25 + 5 + 25);
});

/**
 * Runs a whole guest script against a fake Android in a temporary folder.
 * `phone` is shell code that answers what the script runs inside Android ($*).
 */
function guest(t, script, args, { phone = ":", prelude = "", files = {}, env = {} }) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-guest-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const [name, body] of Object.entries({ "android/data/misc/.keep": "", "android/data/local/tmp/.keep": "", "tmp/.keep": "", ...files })) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), body);
		if (body.startsWith("#!")) chmodSync(join(dir, name), 0o755);
	}
	const text = readFileSync(docker(script), "utf8")
		.replaceAll("/mnt/host/", `${dir}/host/`).replaceAll(" /tmp/", ` ${dir}/tmp/`)
		.replaceAll("/android/data", `${dir}/android/data`).replace("A=/android\n", `A=${dir}/android\n`);
	const r = spawnSync("busybox", ["ash", "-c", `
		ps() { echo "7 /system/bin/init second_stage"; }
		phone() { ${phone}\n }
		nsenter() { while [ "$1" != -w ]; do shift; done; shift; echo "$*" >> ${dir}/calls; phone "$@"; }
		chown() { :; }
		${prelude}
		${text}`, script, ...args.map((arg) => arg.replace("/android/", `${dir}/android/`))], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
	return { ...r, dir, calls: existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "" };
}

const refuses = `*set-webview-implementation*) echo "Failed to switch to com.android.webview"; return 1 ;;`;

test("android-install.sh says when Android does not use the WebView it installed", opts, (t) => {
	const r = guest(t, "android-install.sh", ["/android/data/local/tmp/webview.apk", "webview"], {
		files: { "android/data/local/tmp/webview.apk": "apk" },
		phone: `case "$*" in
			*boot_completed) echo 1 ;;
			*"package install"*) touch $A/installed; echo Success ;;
			*"package path"*) [ ! -e $A/installed ] || echo package:/data/app/webview/base.apk ;;
			${refuses}
			esac`,
	});
	assert.equal(r.status, 1, r.stdout);
	assert.match(r.stdout, /^Failure \[Android does not use it: Failed to switch to com\.android\.webview\]$/m);
});

test("android-webview.sh enable fails when Android refuses the WebView or it is not ours", opts, (t) => {
	const ours = `*"list packages -s"*) echo package:com.android.webview ;;`;
	const refused = guest(t, "android-webview.sh", ["enable"], { phone: `case "$*" in ${ours} ${refuses} esac` });
	assert.equal(refused.status, 1, refused.stdout);
	assert.match(refused.stdout, /Failed to switch/);
	assert.equal(guest(t, "android-webview.sh", ["enable"], {}).status, 1);
	assert.equal(guest(t, "android-webview.sh", ["enable"], { phone: `case "$*" in ${ours} esac` }).status, 0);
});

test("android-webview.sh pin asks for another try when the launcher's database is locked", opts, (t) => {
	const r = guest(t, "android-webview.sh", ["pin"], { phone: `case "$*" in
		"sh -c for p"*) echo launcher.db ;;
		*INSERT*) echo "Error: database is locked" >&2; return 5 ;;
		*pidof*) return 1 ;;
		esac` });
	assert.match(r.stdout, /^wait db/m);
	assert.doesNotMatch(r.stdout, /^pinned/m);
});
