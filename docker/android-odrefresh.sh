#!/bin/sh
# Guest: compile the boot classpath extensions and system_server's jars with
# odrefresh (what odsign would have done at boot), into /data.
. /mnt/host/android-ns.sh
s=$(cut -d' ' -f1 /proc/uptime)
$CH /system/bin/sh -c '/apex/com.android.art/bin/odrefresh --force-compile' > /tmp/odrefresh.log 2>&1
echo "=== odrefresh exit $? after $(echo "$(cut -d' ' -f1 /proc/uptime) - $s" | bc) s"
tail -25 /tmp/odrefresh.log | cut -c1-220
echo "=== artifacts:"
$CH /system/bin/ls -la /data/misc/apexdata/com.android.art/dalvik-cache/arm64 2>&1 | head -30
$CH /system/bin/du -sh /data/misc/apexdata/com.android.art/dalvik-cache 2>&1
