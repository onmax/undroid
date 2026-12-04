import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// docker/microg/*.py rewrite Android's framework at image-build time, so each
// aborts rather than guess. The fixtures are the smallest inputs they accept.
const python = spawnSync("python3", ["-I", "-c", ""]).error ? undefined : "python3";
const opts = { skip: python ? false : "python3 is not installed" };

const script = (name) => new URL(`../../docker/microg/${name}`, import.meta.url).pathname;
const py = (name, args) => spawnSync("python3", ["-I", script(name), ...args], { encoding: "utf8" });
const pyCode = (code, args = []) => spawnSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8" });

function tempDir(t) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-microg-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function fixture(t, name, text) {
	const path = join(tempDir(t), name);
	writeFileSync(path, text);
	return path;
}

const GEN = ".method public final generatePackageInfo(Lcom/android/server/pm/pkg/PackageStateInternal;JI)Landroid/content/pm/PackageInfo;";
const engine = (body) => `.class public final Lcom/android/server/pm/ComputerEngine;\n\n${GEN}\n${body}.end method\n\n.method other()V\n    return-object v1\n.end method\n`;

test("hook.py hooks every return of generatePackageInfo and nothing else", opts, (t) => {
	const path = fixture(t, "ComputerEngine.smali", engine("    .locals 2\n\n    if-eqz p1, :cond_0\n\n    return-object v0\n\n    :cond_0\n    const/4 v1, 0x0\n\n    return-object v1\n"));
	const r = py("hook.py", [path]);
	assert.equal(r.status, 0, r.stderr);
	const out = readFileSync(path, "utf8");
	assert.match(r.stdout, /2 returns hooked/);
	assert.equal(out.match(/MicrogSpoof;->apply/g).length, 2);
	assert.match(out, /invoke-static \{v0\}, Lcom\/android\/server\/pm\/MicrogSpoof;->apply[^\n]*\n\n {4}move-result-object v0\n\n {4}return-object v0\n/);
	assert.match(out, /invoke-static \{v1\}/);
	assert.ok(out.endsWith(".method other()V\n    return-object v1\n.end method\n"), "the method after it stays as it was");
});

test("hook.py aborts on a method with no return, and on a second run", opts, (t) => {
	const none = fixture(t, "none.smali", engine("    .locals 1\n\n    throw v0\n"));
	const before = readFileSync(none, "utf8");
	const r = py("hook.py", [none]);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /no return-object in generatePackageInfo/);
	assert.equal(readFileSync(none, "utf8"), before);

	const path = fixture(t, "ok.smali", engine("    .locals 1\n\n    return-object v0\n"));
	assert.equal(py("hook.py", [path]).status, 0);
	const once = readFileSync(path, "utf8");
	const again = py("hook.py", [path]);
	assert.notEqual(again.status, 0);
	assert.match(again.stderr, /already patched/);
	assert.equal(readFileSync(path, "utf8"), once);
});

test("hook.py aborts when the method is not in the file", opts, (t) => {
	const path = fixture(t, "x.smali", ".class public Lx;\n");
	const r = py("hook.py", [path]);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /substring not found/);
});

const KG = ".method public final getKeyguardDrawnTimeout()J";
const boot = "    const-wide/16 v0, 0x1388\n\n    return-wide v0\n";
const window = (body) => `.class public Lcom/android/server/policy/PhoneWindowManager;\n\n${KG}\n    .locals 2\n\n${body}.end method\n`;

test("keyguard.py puts its check before the 5000 ms boot timeout, once", opts, (t) => {
	const path = fixture(t, "PhoneWindowManager.smali", window(boot));
	const r = py("keyguard.py", [path]);
	assert.equal(r.status, 0, r.stderr);
	const out = readFileSync(path, "utf8");
	assert.match(out, /iget-object v0, p0, Lcom\/android\/server\/policy\/PhoneWindowManager;->mKeyguardDelegate/);
	assert.match(out, /iget v1, p0, [^\n]*->mCurrentUserId:I/);
	assert.match(out, /const-wide\/16 v0, 0x0\n\n {4}return-wide v0\n\n {4}:undroid_keyguard_wait\n {4}const-wide\/16 v0, 0x1388\n\n {4}return-wide v0\n\.end method/);
	const again = py("keyguard.py", [path]);
	assert.notEqual(again.status, 0);
	assert.match(again.stderr, /already patched/);
	assert.equal(readFileSync(path, "utf8"), out);
});

for (const [name, body, found] of [
	["no boot timeout", "    const-wide/16 v0, 0x0\n\n    return-wide v0\n", 0],
	["two boot timeouts", `${boot}\n    :again\n${boot}`, 2],
]) {
	test(`keyguard.py aborts and leaves the file alone with ${name}`, opts, (t) => {
		const path = fixture(t, "PhoneWindowManager.smali", window(body));
		const before = readFileSync(path, "utf8");
		const r = py("keyguard.py", [path]);
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, new RegExp(`${found} 5000 ms boot timeouts, expected 1`));
		assert.equal(readFileSync(path, "utf8"), before);
	});
}

const MAKE_ZIP = `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr(zipfile.ZipInfo("classes.dex", (2020, 1, 1, 0, 0, 0)), b"old dex", zipfile.ZIP_STORED)
    z.writestr(zipfile.ZipInfo("a", (2020, 1, 1, 0, 0, 0)), b"x", zipfile.ZIP_STORED)
    z.writestr(zipfile.ZipInfo("META-INF/MANIFEST.MF", (2020, 1, 1, 0, 0, 0)), b"manifest" * 50, zipfile.ZIP_DEFLATED)
`;
const READ_ZIP = `
import json, struct, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
f = open(sys.argv[1], "rb")
res = {}
for i in z.infolist():
    f.seek(i.header_offset + 26)
    n, e = struct.unpack("<HH", f.read(4))
    res[i.filename] = [z.read(i).decode(), (i.header_offset + 30 + n + e) % 4 if i.compress_type == zipfile.ZIP_STORED else None]
print(json.dumps(res))
`;

test("repack.py swaps one entry and keeps stored entries 4-byte aligned", opts, (t) => {
	const dir = tempDir(t);
	const src = join(dir, "services.jar");
	const out = join(dir, "out.jar");
	const dex = join(dir, "new.dex");
	writeFileSync(dex, "a new, longer dex");
	assert.equal(pyCode(MAKE_ZIP, [src]).status, 0);

	const r = py("repack.py", [src, out, `classes.dex=${dex}`]);
	assert.equal(r.status, 0, r.stderr);
	const entries = JSON.parse(pyCode(READ_ZIP, [out]).stdout);
	assert.deepEqual(Object.keys(entries), ["classes.dex", "a", "META-INF/MANIFEST.MF"]);
	assert.deepEqual(entries["classes.dex"], ["a new, longer dex", 0]);
	assert.deepEqual(entries.a, ["x", 0]);
	assert.equal(entries["META-INF/MANIFEST.MF"][0], "manifest".repeat(50));
});

test("repack.py aborts when a replacement is not in the archive", opts, (t) => {
	const dir = tempDir(t);
	const src = join(dir, "services.jar");
	writeFileSync(join(dir, "new.dex"), "x");
	assert.equal(pyCode(MAKE_ZIP, [src]).status, 0);
	const r = py("repack.py", [src, join(dir, "out.jar"), `classes2.dex=${join(dir, "new.dex")}`]);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /not in .*services\.jar: classes2\.dex/);
});

const NS = 'xmlns:android="http://schemas.android.com/apk/res/android"';

test("privperms.py lists the privileged permissions an app requests and does not declare", opts, (t) => {
	const framework = fixture(t, "fw.xml", `<manifest ${NS} package="android">
	<permission android:name="p.PRIV" android:protectionLevel="signature|privileged"/>
	<permission android:name="p.OTHER" android:protectionLevel="dangerous"/>
	<permission android:name="p.OWN" android:protectionLevel="privileged"/>
</manifest>`);
	const app = fixture(t, "app.xml", `<manifest ${NS} package="org.example.app">
	<permission android:name="p.OWN" android:protectionLevel="privileged"/>
	<uses-permission android:name="p.PRIV"/>
	<uses-permission android:name="p.OTHER"/>
	<uses-permission android:name="p.OWN"/>
	<uses-permission android:name="p.UNKNOWN"/>
</manifest>`);
	const r = py("privperms.py", [framework, app]);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout, `<?xml version="1.0" encoding="utf-8"?>
<permissions>
    <privapp-permissions package="org.example.app">
        <permission name="p.PRIV"/>
    </privapp-permissions>
</permissions>
`);
	assert.match(r.stderr, /org\.example\.app: 1 of 4 requested permissions are privileged/);
});
