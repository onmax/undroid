#!/bin/sh
. /mnt/host/android-ns.sh
timeout 30 $CH /system/bin/logcat -d -v time 2>/dev/null > /tmp/all.log
NP=$(grep -m1 -oE "[EIWDF]/Netd *\( *[0-9]+\)" /tmp/all.log | grep -oE "[0-9]+")
echo "=== first netd pid $NP"
grep -E "\( *$NP\)" /tmp/all.log | grep -E "IptablesRestoreController|E\/|netd " | cut -c1-200 | tail -${N:-40}
