import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("android-install.sh write_splits passes each file name as one argument", opts, (t) => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-install-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const names = ["My App.apk", "split_config.arm64_v8a.apk"];
	for (const n of names) writeFileSync(join(dir, n), "x");
	const r = ash(`. ${docker("android-install.sh")}
		pm() { printf '%s\\n' "$*" | tr ' ' '_' >> "${dir}/log"; echo Success; }
		PM=pm
		fail() { echo "fail: $1"; exit 1; }
		write_splits 7 "$(printf '%s\\n' "${dir}/My App.apk" "${dir}/split_config.arm64_v8a.apk")"`, { ANDROID_INSTALL_SOURCE_ONLY: "1" });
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
	const r = ash(`. ${docker("android-install.sh")}
		pm() { echo "$1" >> "${dir}/log"; echo Failure; }
		PM=pm
		fail() { echo "fail: $1"; exit 1; }
		write_splits 7 "${dir}/a.apk"`, { ANDROID_INSTALL_SOURCE_ONLY: "1" });
	assert.equal(r.status, 1);
	assert.match(r.stdout, /fail: writing a\.apk: .*Failure/s);
	assert.deepEqual(lines(readFileSync(join(dir, "log"), "utf8")), ["install-write", "install-abandon"]);
});

// stage() from android-chroot.sh, cut out of the script (the script mounts things when sourced)
const stage = (() => {
	const text = readFileSync(docker("android-chroot.sh"), "utf8");
	return /^stage\(\) \{\n[\s\S]*?^\}$/m.exec(text)?.[0] ?? "";
})();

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

// ps -o pid,args as the guest prints it: Alpine's init, the first-stage init
// that is not Android's, Android's init and its subcontext children
const PS = ["PID   COMMAND", "1 /sbin/init", "9 /system/bin/init selinux_setup", "412 /system/bin/init second_stage androidboot.hardware=redroid",
	"530 /system/bin/init subcontext u:r:vendor_init:s0 15", "531 /system/bin/ueventd"];
const ns = (ps) => ash(`ps() { printf '%s\\n' ${ps.map((l) => `'${l}'`).join(" ")}; }
	. ${docker("android-ns.sh")}
	echo "IPID=$IPID"; echo "CH=$CH"`);

test("android-ns.sh finds Android's second-stage init and enters its namespaces", opts, () => {
	const r = ns(PS);
	assert.equal(r.status, 0, r.stderr);
	const [ipid, ch] = lines(r.stdout);
	assert.equal(ipid, "IPID=412");
	assert.match(ch, /^CH=\S*nsenter -t 412 -m -p -u -r -w$/);
});

test("android-ns.sh leaves IPID empty when Android is not running", opts, () => {
	const r = ns(PS.slice(0, 3));
	assert.equal(lines(r.stdout)[0], "IPID=");
});

// One copy of the IPID/nsenter lines: every script that uses them sources android-ns.sh
test("guest scripts source android-ns.sh instead of pasting its lines", () => {
	const dirs = ["docker", "scripts"].map((d) => new URL(`../../${d}/`, import.meta.url).pathname);
	const files = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".sh")).map((f) => join(d, f)));
	const own = docker("android-ns.sh");
	const bad = files.filter((f) => f !== own).flatMap((f) => {
		const text = readFileSync(f, "utf8");
		const uses = /\$CH\b|\$IPID\b|\$\{IPID\}/.test(text);
		const sources = text.includes(". /mnt/host/android-ns.sh");
		return [/nsenter -t/.test(text) && `${f}: pastes nsenter`, /second_stage \{print/.test(text) && `${f}: pastes the IPID lookup`, uses && !sources && `${f}: uses IPID/CH without sourcing`].filter(Boolean);
	});
	assert.deepEqual(bad, []);
});

// The wait for Android's init from android-preboot.sh, cut out of the script, with android-ns.sh from the repo
const waitForInit = /^i=0\nwhile [\s\S]*?^\[ -n "\$IPID" \].*$/m.exec(readFileSync(docker("android-preboot.sh"), "utf8"))?.[0].replace("/mnt/host/", docker("")) ?? "";

test("android-preboot.sh waits 120 s for Android's init, in 60 waits of 2 s", opts, () => {
	const r = ash(`ps() { echo "PID COMMAND"; }\nsleep() { echo "sleep $1"; }\n${waitForInit}`);
	assert.equal(r.status, 1, r.stderr);
	const out = lines(r.stdout);
	assert.equal(out.filter((l) => l === "sleep 2").length, 60);
	assert.equal(out.at(-1), "preboot: FAILED: Android's init did not start");
});

test("android-preboot.sh finds an init that appears at the 120th second", opts, () => {
	const r = ash(`slept=0\nsleep() { slept=$((slept + 1)); }
		ps() { echo "PID COMMAND"; [ $slept -lt 60 ] || echo "412 /system/bin/init second_stage"; }
		${waitForInit}\necho "IPID=$IPID after $slept waits"`);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(lines(r.stdout).at(-1), "IPID=412 after 60 waits");
});

// unmount_data() from android-preboot.sh, cut out of the script (the script boots Android when run)
const unmountData = /^unmount_data\(\) \{\n[\s\S]*?^\}$/m.exec(readFileSync(docker("android-preboot.sh"), "utf8"))?.[0] ?? "";

test("android-preboot.sh reports /data's usage from before the umount", opts, () => {
	assert.ok(unmountData.startsWith("unmount_data()"));
	// busybox runs its own df/umount/sync before anything on PATH, so the stubs are functions;
	// once /data is unmounted, df of its path shows the row of what is under it
	const r = ash(`fail() { echo "fail: $1"; }
		sync() { :; }
		umount() { unmounted=1; }
		df() { if [ -n "$unmounted" ]; then echo "devtmpfs 1G 0 1G 0% /dev"; else echo "/dev/wdd 8G 3G 5G 37% /android/data"; fi; }
		${unmountData}
		unmount_data`);
	assert.deepEqual(lines(r.stdout), ["preboot: /data unmounted", "/dev/wdd 8G 3G 5G 37% /android/data"]);
});

// init.usb.rc as Android 16 ships it, cut to the adbd service and its neighbours
const USB_RC = `on post-fs-data
    mkdir /data/adb 0700 root root encryption=Require

# adbd is controlled via property triggers in init.<platform>.usb.rc
service adbd /system/bin/adbd --root_seclabel=u:r:su:s0
    class core
    socket adbd seqpacket 660 system system
    disabled
    updatable
    seclabel u:r:adbd:s0
    user root

on property:sys.usb.config=none && property:sys.usb.configfs=0
    stop adbd
`;
const stubAdbd = (text) => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-init-"));
	try {
		writeFileSync(join(dir, "init.usb.rc"), text);
		return ash(`. ${docker("android-init.sh")}; stub_adbd ${dir}/init.usb.rc`, { ANDROID_INIT_SOURCE_ONLY: "1" });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

test("android-init.sh stub_adbd replaces adbd's service and keeps the rest", opts, () => {
	const r = stubAdbd(USB_RC);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout, USB_RC.replace(/^service adbd [^]*?\n\n/m, "service adbd /system/bin/true\n    oneshot\n\n"));
});

for (const [name, text] of [["no adbd service", USB_RC.replace(/^service adbd/m, "service adbd2")], ["adbd twice", USB_RC + USB_RC]]) {
	test(`android-init.sh stub_adbd fails on ${name}`, opts, () => {
		assert.equal(stubAdbd(text).status, 1);
	});
}

test("android-init.sh init_exited ends with init's status and its output", opts, () => {
	const r = ash(`. ${docker("android-init.sh")}; tail() { echo boom; }; sh -c 'exit 3' & INIT=$!; init_exited`, { ANDROID_INIT_SOURCE_ONLY: "1" });
	assert.equal(r.status, 1);
	assert.deepEqual(lines(r.stdout).slice(-3), ["=== init stdout/stderr:", "boom", "android-init.sh: Android's init exited (status 3)"]);
});

for (const [name, report, line] of [
	["REPORT=0", "0", "=== starting init second_stage (REPORT=0: waiting until it exits)"],
	["the default", "", "=== starting init second_stage (waiting 60s)"],
]) {
	test(`android-init.sh's start line is true with ${name}`, opts, () => {
		const r = ash(`. ${docker("android-init.sh")}; WAIT=60; start_line`, { ANDROID_INIT_SOURCE_ONLY: "1", ...(report && { REPORT: report }) });
		assert.equal(r.stdout.trim(), line);
	});
}

// Outside the guest there is no /android: the script must stop at its first check
test("android-init.sh ends with one line for the page when Android's init is missing", existsSync("/android") ? { skip: "this machine has /android" } : opts, () => {
	const r = spawnSync("busybox", ["ash", docker("android-init.sh"), "1"], { encoding: "utf8", env: { PATH: process.env.PATH } });
	assert.equal(r.status, 1);
	assert.equal(lines(r.stdout).at(-1), "android-init.sh: no Android init at /android/system/bin/init (is system.img attached?)");
});
