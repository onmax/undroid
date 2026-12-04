#!/bin/sh
# Guest: after android-init.sh, probe from inside init's mount namespace.
. /mnt/host/android-ns.sh
echo "init pid $IPID"
$CH /system/bin/toybox ls /apex | head -5
$CH /system/bin/getprop ro.build.version.sdk; echo "getprop rc=$?"
