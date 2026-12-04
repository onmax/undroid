#!/bin/sh
# Guest: why SettingsProvider cannot open its database.
. /mnt/host/android-ns.sh
echo "=== /data mount:"; grep " /android/data \| /data " /proc/mounts | head -3
echo "=== /data/user_de/0:"; $CH /system/bin/ls -laZ /data/user_de/0 2>&1 | head -8
$CH /system/bin/ls -laZ /data/user_de/0/com.android.providers.settings /data/user_de/0/com.android.providers.settings/databases 2>&1 | head -12
timeout 30 $CH /system/bin/logcat -d -b all -v time 2>/dev/null | grep -v ld.config > /tmp/all.log
echo "=== the exception, in full:"
grep -m3 -E "SQLiteCantOpenDatabaseException|SQLiteLog|sqlite" /tmp/all.log | fold -w 200
grep -m6 -E "E/SQLiteLog|E/SQLiteDatabase" /tmp/all.log | fold -w 200
echo "=== installd / package data:"
grep -E "installd|InstalldNative|prepareAppData|createAppData|com.android.providers.settings" /tmp/all.log | grep -vE "avc:" | awk '!seen[substr($0,20)]++' | head -15 | cut -c1-220
