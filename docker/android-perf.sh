#!/bin/sh
# Guest: where Android's boot time goes, and whether ART uses compiled code.
. /mnt/host/android-ns.sh
timeout 30 $CH /system/bin/logcat -d -b all -v time 2>/dev/null | grep -v ld.config > /tmp/all.log
echo "=== milestones (uptime ms):"
grep -E "boot_progress_(start|preload_end|system_run|pms_ready|ams_ready|enable_screen)|sf_stop_bootanim" /tmp/all.log | sed -E 's/.*I\/(boot_progress_[a-z_]+|sf_stop_bootanim)\( *[0-9]+\): ([0-9]+).*/\1 \2/' | head -10
echo "=== bytecode verification at run time:"
grep -E "Verification of .* took" /tmp/all.log | awk '{
	n++; for (i = 1; i <= NF; i++) if ($i == "took") { t = $(i + 1); u = t; sub(/[0-9.]+/, "", u); v = t + 0;
		if (u == "s") s += v; else if (u == "ms") s += v / 1000; else if (u == "us") s += v / 1e6 } }
	END { printf "%d methods, %.1f s in total\n", n, s }'
grep -E "Verification of .* took" /tmp/all.log | grep -oE "Verification of [^ ]+ [^ (]+" | sed -E 's/.* ([a-z]+\.[a-z]+\.[a-z]+).*/\1/' | sort | uniq -c | sort -rn | head -6
echo "=== compiled code (oat/odex) problems:"
grep -iE "odex|\.oat|oat file|OatFileAssistant|dex2oat|odrefresh|odsign|out of date|Rejecting|boot image" /tmp/all.log \
	| awk '{k=$0; sub(/^[0-9-]+ [0-9:.]+ /,"",k); gsub(/\( *[0-9]+\)/,"",k); if (!seen[k]++) print}' | head -25 | cut -c1-220
echo "=== /data/misc/apexdata/com.android.art/dalvik-cache:"
$CH /system/bin/ls -la /data/misc/apexdata/com.android.art/dalvik-cache/arm64 2>&1 | head -8
