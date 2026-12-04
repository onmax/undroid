#!/bin/sh
# Guest: everything the first system_server logged, and how it died.
. /mnt/host/android-ns.sh
timeout 30 $CH /system/bin/logcat -d -b all -v time 2>/dev/null | grep -v ld.config > /tmp/all.log
SS=$(sed -n 's/.*System server process \([0-9]*\) has been created.*/\1/p' /tmp/all.log | head -1)
echo "=== system_server pid $SS"
grep -E "\( *$SS\)" /tmp/all.log | grep -vE "avc:|SystemServerTiming" | cut -c1-230 | head -${N:-80}
echo "=== around its death:"
grep -nE "Process $SS |pid ${SS}[^0-9]|\b$SS\b.*(died|exited|killed|signal)|Exit zygote|System server process .* has died|Zygote.*died" /tmp/all.log | cut -c1-230 | head -10
echo "=== init: service deaths and restarts (kernel log):"
dmesg | grep -E "init: (Service '[^']*' \(pid [0-9]+\) (received signal|exited)|Sending signal 9 to service 'zygote'|Command 'restart[^']*zygote)|starting service 'zygote'" \
	| sed 's/^\[[ 0-9.]*\] //' | grep -vE "vendor\.|audioserver|media" | head -${M:-40} | cut -c1-200
