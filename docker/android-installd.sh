#!/bin/sh
. /mnt/host/android-ns.sh
echo "=== installd state: $($CH /system/bin/getprop init.svc.installd)"
echo "=== init on installd:"; dmesg | grep -iE "installd" | sed 's/^\[[ 0-9.]*\] //' | awk '!seen[$0]++' | head -10
timeout 30 $CH /system/bin/logcat -d -b all -v time 2>/dev/null | grep -v ld.config > /tmp/all.log
echo "=== installd's log:"
grep -E "installd" /tmp/all.log | grep -vE "avc:|trying again" | awk '{k=$0; sub(/^[0-9-]+ [0-9:.]+ /,"",k); gsub(/\( *[0-9]+\)/,"",k); if (!seen[k]++) print}' | head -20 | cut -c1-220
echo "=== installd crash:"
awk '/Cmdline: .*installd/{n=1} n' /tmp/all.log | grep -E "Abort message|signal|#0[0-6] " | head -9 | sed 's/.*DEBUG *( *[0-9]*): *//' | cut -c1-200
echo "=== createAppDataBatched exception:"
grep -B3 "createAppDataBatched" /tmp/all.log | head -6 | cut -c1-220
