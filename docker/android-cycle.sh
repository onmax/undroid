#!/bin/sh
# Guest: the full logcat of one zygote cycle (end of preload to the next
# start), and the crash buffer.
. /mnt/host/android-ns.sh
timeout 30 $CH /system/bin/logcat -d -v time 2>/dev/null | grep -v ld.config > /tmp/all.log
echo "=== logcat lines: $(wc -l < /tmp/all.log)"
awk '/D\/Zygote.*end preload/ {n++} n==1' /tmp/all.log | awk '/START com.android.internal.os.ZygoteInit/ {exit} {print}' \
	| grep -vE "avc:|SELinux|I/chatty" | cut -c1-230 | head -${N:-120}
echo "=== crash buffer (system_server / zygote):"
timeout 20 $CH /system/bin/logcat -d -b crash -v time 2>/dev/null | grep -E "system_server|zygote|AndroidRuntime|FATAL|Exception|at " | head -40 | cut -c1-230
