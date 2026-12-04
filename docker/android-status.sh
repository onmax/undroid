#!/bin/sh
# Guest: after android-init.sh, report zygote/system_server progress from
# inside Android (init's mount and PID namespaces).
. /mnt/host/android-ns.sh
echo "=== uptime: $(cut -d' ' -f1 /proc/uptime)s"
echo "=== java processes:"; ps -o pid,user,time,args | grep -E "zygote|system_server|app_process|com\.|android\." | grep -v grep | cut -c1-120
echo "=== services stopped by unkernel.rc / not running:"; $CH /system/bin/getprop | grep -E "init.svc" | grep -vE "running|stopped\]" | head
echo "=== Zygote / SystemServer log:"
timeout 20 $CH /system/bin/logcat -d -v time -s Zygote:* ZygoteInit:* SystemServer:* SystemServerTiming:* SystemServiceManager:* ActivityManager:* AndroidRuntime:* ServiceManager:* 2>/dev/null | grep -v ld.config | tail -${N:-50}
echo "=== boot_completed: $($CH /system/bin/getprop sys.boot_completed)"
