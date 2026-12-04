#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Guest side (Alpine, root): boot Android once on a blank /data (the disk
# labelled "data") and shut it down cleanly, so that disk can ship as a
# pre-booted /data: a first boot (package setup, code verification, the
# launcher's first start) takes ~10 minutes in Node and much longer in a
# browser; later boots reuse what it wrote.
#   android-preboot.sh [max seconds to boot_completed, 1800] [settle seconds, 120]
MAX=${1:-1800}
SETTLE=${2:-120}
/mnt/host/android-init.sh $((MAX + SETTLE + 600)) > /tmp/init-report.txt 2>&1 &
REPORT=$!
# Android's init, once android-init.sh started it
i=0
while [ $i -le 120 ]; do
	. /mnt/host/android-ns.sh
	[ -z "$IPID" ] || break
	sleep 2; i=$((i + 2))
done
[ -n "$IPID" ] || { echo "preboot: FAILED: Android's init did not start"; exit 1; }
prop() { $CH /system/bin/getprop "$1" 2>/dev/null; }
failed=""
fail() { echo "preboot: $1"; failed="$failed; $1"; }
# Written after shutdown: a running GmsCore would write its cached prefs back,
# and with check-in on during the pre-boot every visitor would share its IDs
MICROG_ON="checkin_enable_service gcm_enable_mcs_service vending_licensing vending_split_install vending_asset_delivery"
microg_defaults() {
	f=/android/data/data/com.google.android.gms/shared_prefs/com.google.android.gms_preferences.xml
	[ -f $f ] || { fail "no $f, microG defaults not set"; return; }
	if ! (
		sed -E -e "/name=\"(device_profile_serial|$(echo $MICROG_ON | tr ' ' '|'))\"/d" \
			-e 's:<map */>:<map>:' -e '/<\/map>/d' $f || exit 1
		for k in $MICROG_ON; do echo "    <boolean name=\"$k\" value=\"true\" />" || exit 1; done
		echo '</map>'
	) > /tmp/microg-prefs.xml; then
		fail "making $f's new contents failed, microG defaults not set"
		return
	fi
	if ! cat /tmp/microg-prefs.xml > $f || ! cmp -s /tmp/microg-prefs.xml $f; then
		fail "writing $f failed, microG defaults not set"
		return
	fi
	echo "preboot: microG prefs:"
	cat $f
}
# df must measure /data before the umount: after it, df of the path is the root's row
unmount_data() {
	sync
	usage=$(df -h /android/data 2>/dev/null | tail -1)
	if umount /android/data 2>/dev/null; then
		echo "preboot: /data unmounted"
	else
		fail "/data still mounted: $(grep ' /android/data ' /proc/mounts)"
	fi
	echo "$usage"
}
t=0
while [ $t -lt $MAX ] && [ "$(prop sys.boot_completed)" != 1 ]; do sleep 10; t=$((t + 10)); done
if [ "$(prop sys.boot_completed)" != 1 ]; then
	echo "preboot: FAILED: no boot_completed after ${MAX}s"
	exit 1
fi
echo "preboot: boot_completed after ~${t}s; settling ${SETTLE}s (BOOT_COMPLETED receivers, the launcher)"
sleep $SETTLE
echo "preboot: home activity: $($CH /system/bin/dumpsys activity activities 2>/dev/null | grep -m1 -E 'mResumedActivity|topResumedActivity' | sed 's/^ *//')"
# Leave out what belongs to this boot only
$CH /system/bin/sh -c 'rm -rf /data/tombstones/* /data/system/dropbox/* /data/anr/* /data/.unkernel-boots' 2>/dev/null
gms=""
if $CH /system/bin/pm path com.google.android.gms > /dev/null 2>&1; then
	gms=1
	ops=/android/data/misc_de/0/apexdata/com.android.permission/access.abx
	touch /tmp/appops-mark
	if ! $CH /system/bin/appops set com.google.android.gms SYSTEM_ALERT_WINDOW allow ||
		! $CH /system/bin/appops get com.google.android.gms SYSTEM_ALERT_WINDOW | grep -q "SYSTEM_ALERT_WINDOW: allow"; then
		fail "microG SYSTEM_ALERT_WINDOW not set"
	else
		# The permission module saves app-op modes to access.abx seconds later, and
		# a sys.powerctl shutdown does not wait for it
		i=0
		while [ $i -lt 30 ] && ! [ $ops -nt /tmp/appops-mark ]; do sleep 1; i=$((i + 1)); done
		if [ $ops -nt /tmp/appops-mark ]; then
			echo "preboot: microG SYSTEM_ALERT_WINDOW saved after ${i}s"
		else
			fail "microG SYSTEM_ALERT_WINDOW not saved after ${i}s"
		fi
	fi
fi
# A clean shutdown: init stops the services, syncs and unmounts what it
# mounted, then reboot() ends its PID namespace
$CH /system/bin/setprop sys.powerctl shutdown
i=0
while [ $i -lt 180 ] && kill -0 $IPID 2>/dev/null; do sleep 2; i=$((i + 2)); done
kill $REPORT 2>/dev/null
if kill -0 $IPID 2>/dev/null; then
	fail "init still running after ${i}s; microG defaults not set"
else
	echo "preboot: Android shut down after ${i}s"
	[ -z "$gms" ] || microg_defaults
fi
unmount_data
if [ -n "$failed" ]; then
	echo "preboot: FAILED:${failed#;}"
	exit 1
fi
echo "preboot: OK"
