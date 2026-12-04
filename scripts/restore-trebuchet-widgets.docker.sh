#!/bin/bash
# Build the Google Search widget stub Trebuchet's default home binds, rebuild
# the Install WebView APK without a competing HOME activity, and install both.
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq aapt apksigner dalvik-exchange openjdk-21-jdk-headless \
  android-sdk-platform-23 zip unzip python3 e2fsprogs >/dev/null

AJAR=$(find /usr/lib/android-sdk/platforms -name android.jar | head -1)
[ -n "$AJAR" ] || { echo "no android.jar" >&2; exit 1; }
DX=/usr/lib/android-sdk/build-tools/debian/dx

keytool -genkeypair -keystore /tmp/debug.keystore -alias android -storepass android \
  -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=Undroid" -noprompt >/dev/null 2>&1 || true

sign() {
	apksigner sign --ks /tmp/debug.keystore --ks-pass pass:android --key-pass pass:android \
		--out "$2" "$1"
	apksigner verify "$2"
}

# --- Google Search widget stub ---
QSB=/src/scripts/qsb-stub
WORK=/tmp/qsb
rm -rf "$WORK"
mkdir -p "$WORK/gen" "$WORK/classes"
aapt package -f -m -J "$WORK/gen" -M "$QSB/AndroidManifest.xml" -S "$QSB/res" -I "$AJAR" \
  --min-sdk-version 21 --target-sdk-version 33
javac --release 8 -cp "$AJAR" -d "$WORK/classes" "$WORK/gen/com/google/android/googlequicksearchbox/R.java" \
  "$QSB/SearchWidgetProvider.java" "$QSB/SearchActivity.java"
$DX --dex --output="$WORK/classes.dex" "$WORK/classes"
aapt package -f -M "$QSB/AndroidManifest.xml" -S "$QSB/res" -I "$AJAR" -F "$WORK/unsigned.apk" \
  --min-sdk-version 21 --target-sdk-version 33
cd "$WORK"
aapt add unsigned.apk classes.dex >/dev/null
sign unsigned.apk /tdata/GoogleQuickSearchBox.apk
aapt dump xmltree /tdata/GoogleQuickSearchBox.apk AndroidManifest.xml | grep -E "SearchWidget|APPWIDGET" | head
ls -l /tdata/GoogleQuickSearchBox.apk

# --- Install WebView stub (launcher shortcut only, not HOME) ---
STUB=/src/scripts/webview-stub
WORK=/tmp/wv
rm -rf "$WORK"
mkdir -p "$WORK/classes" "$WORK/android" "$WORK/res/mipmap-mdpi" "$WORK/res/mipmap-hdpi"
python3 - <<'PY'
from pathlib import Path
import struct, zlib

def png(path, size, rgb=(61, 220, 132)):
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            r, g, b = rgb
            u = (y + 1) / size
            on = False
            for cx in (0.18, 0.40, 0.60, 0.82):
                dx = abs((x / size) - cx)
                if 0.22 < u < 0.82 and dx < 0.07 + 0.04 * abs(u - 0.5):
                    on = True
            if on:
                r, g, b = 255, 255, 255
            row += bytes((r, g, b))
        rows.append(bytes(row))
    raw = b"".join(rows)
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    Path(path).write_bytes(
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    )

png("/tmp/wv/res/mipmap-mdpi/ic_launcher.png", 48)
png("/tmp/wv/res/mipmap-hdpi/ic_launcher.png", 72)
PY
find "$STUB/android-stubs" -name '*.java' > "$WORK/stubs.list"
find "$STUB" -maxdepth 1 -name '*.java' > "$WORK/src.list"
javac --release 8 -d "$WORK/android" @"$WORK/stubs.list"
javac --release 8 -cp "$WORK/android" -d "$WORK/classes" @"$WORK/src.list"
$DX --dex --output="$WORK/classes.dex" "$WORK/classes"
aapt package -f -M "$STUB/AndroidManifest.xml" -S "$WORK/res" -I "$AJAR" -F "$WORK/unsigned.apk" \
  --min-sdk-version 21 --target-sdk-version 33
cd "$WORK"
aapt add unsigned.apk classes.dex >/dev/null
sign unsigned.apk /tdata/UndroidWebView.apk
ls -l /tdata/UndroidWebView.apk

label=/tmp/selinux
debugfs -R "ea_get -V /system/product/app/LatinIME/LatinIME.apk security.selinux" /img/system.img \
  2>/dev/null | tr -d '\n' > "$label" || echo -n "u:object_r:system_file:s0" > "$label"
echo "selinux $(cat $label)"

debugfs -w -f - /img/system.img <<EOF
rm /system/product/app/UndroidWebView/UndroidWebView.apk
write /tdata/UndroidWebView.apk /system/product/app/UndroidWebView/UndroidWebView.apk
ea_set -f $label /system/product/app/UndroidWebView/UndroidWebView.apk security.selinux
mkdir /system/product/app/GoogleQuickSearchBox
write /tdata/GoogleQuickSearchBox.apk /system/product/app/GoogleQuickSearchBox/GoogleQuickSearchBox.apk
ea_set -f $label /system/product/app/GoogleQuickSearchBox/GoogleQuickSearchBox.apk security.selinux
EOF

echo "==== verify ===="
debugfs -R "ls -l /system/product/app/GoogleQuickSearchBox" /img/system.img
debugfs -R "ls -l /system/product/app/DeskClock" /img/system.img
debugfs -R "ls -l /system/product/priv-app/Eleven" /img/system.img
debugfs -R "ls -l /system/product/app/UndroidWebView" /img/system.img
echo "restore-trebuchet-widgets: done"
