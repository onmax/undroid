#!/bin/bash
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq aapt apksigner dalvik-exchange openjdk-21-jdk-headless \
  android-sdk-platform-23 zip unzip python3 e2fsprogs >/dev/null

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
print("icons ok")
PY

find "$STUB/android-stubs" -name '*.java' > "$WORK/stubs.list"
find "$STUB" -maxdepth 1 -name '*.java' > "$WORK/src.list"
echo "stubs:"; cat "$WORK/stubs.list"
echo "src:"; cat "$WORK/src.list"
javac --release 8 -d "$WORK/android" @"$WORK/stubs.list"
javac --release 8 -cp "$WORK/android" -d "$WORK/classes" @"$WORK/src.list"
/usr/lib/android-sdk/build-tools/debian/dx --dex --output="$WORK/classes.dex" "$WORK/classes"

AJAR=$(find /usr/lib/android-sdk/platforms -name android.jar | head -1)
aapt package -f -M "$STUB/AndroidManifest.xml" -S "$WORK/res" -I "$AJAR" -F "$WORK/unsigned.apk" \
  --min-sdk-version 21 --target-sdk-version 33
cd "$WORK"
aapt add unsigned.apk classes.dex >/dev/null
keytool -genkeypair -keystore "$WORK/debug.keystore" -alias android -storepass android \
  -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=Undroid" -noprompt >/dev/null
apksigner sign --ks "$WORK/debug.keystore" --ks-pass pass:android --key-pass pass:android \
  --out /tdata/UndroidWebView.apk "$WORK/unsigned.apk"
apksigner verify /tdata/UndroidWebView.apk
aapt dump xmltree /tdata/UndroidWebView.apk AndroidManifest.xml | grep -E "HOME|Home|Install" | head -20
ls -l /tdata/UndroidWebView.apk

echo "==== dump orig oat from full image ===="
debugfs -R "dump /system_ext/priv-app/TrebuchetQuickStep/oat/arm64/TrebuchetQuickStep.odex /tdata/TrebuchetQuickStep.odex" /img/system.img.full
debugfs -R "dump /system_ext/priv-app/TrebuchetQuickStep/oat/arm64/TrebuchetQuickStep.vdex /tdata/TrebuchetQuickStep.vdex" /img/system.img.full
ls -l /tdata/Trebuchet.orig.apk /tdata/TrebuchetQuickStep.odex /tdata/TrebuchetQuickStep.vdex

label=$WORK/selinux
debugfs -R "ea_get -V /system_ext/priv-app/TrebuchetQuickStep/TrebuchetQuickStep.apk security.selinux" /img/system.img \
  2>/dev/null | tr -d '\n' > "$label" || echo -n "u:object_r:system_file:s0" > "$label"
echo "selinux $(cat $label)"

debugfs -w -f - /img/system.img <<EOF
rm /system_ext/priv-app/TrebuchetQuickStep/TrebuchetQuickStep.apk
write /tdata/Trebuchet.orig.apk /system_ext/priv-app/TrebuchetQuickStep/TrebuchetQuickStep.apk
ea_set -f $label /system_ext/priv-app/TrebuchetQuickStep/TrebuchetQuickStep.apk security.selinux
write /tdata/TrebuchetQuickStep.odex /system_ext/priv-app/TrebuchetQuickStep/oat/arm64/TrebuchetQuickStep.odex
write /tdata/TrebuchetQuickStep.vdex /system_ext/priv-app/TrebuchetQuickStep/oat/arm64/TrebuchetQuickStep.vdex
rm /system/product/app/UndroidWebView/UndroidWebView.apk
write /tdata/UndroidWebView.apk /system/product/app/UndroidWebView/UndroidWebView.apk
ea_set -f $label /system/product/app/UndroidWebView/UndroidWebView.apk security.selinux
EOF

echo "==== verify image ===="
debugfs -R "ls -l /system_ext/priv-app/TrebuchetQuickStep" /img/system.img
debugfs -R "ls -l /system_ext/priv-app/TrebuchetQuickStep/oat/arm64" /img/system.img
debugfs -R "ls -l /system/product/app/UndroidWebView" /img/system.img
echo "install-home-launcher: done"
