#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Guest side (Alpine, root): run Android's own init (second stage) in the
# root android-chroot.sh assembles, with a minimal /vendor, then report how
# far the boot got: init's log, the running processes, properties, services.
#   android-init.sh [seconds]   (how long to let it boot, default 60)
#   REPORT=0 android-init.sh    (no report: run until init ends, then say why)
WAIT=${1:-60}
A=/android
/mnt/host/android-chroot.sh none
[ -x $A/system/bin/init ] || { echo "android-init.sh: no Android init at $A/system/bin/init (is system.img attached?)"; exit 1; }
if [ "${UNDROID_UNTRUSTED_DATA:-0}" = 1 ]; then
	grep -q "^/dev/[^ ]* $A/data ext4 " /proc/mounts || { echo "untrusted data disk did not mount"; exit 5; }
	rm -rf $A/data/misc/undroid-webview.path $A/data/system/environ/classpath
	rm -rf $A/data/app/*/com.android.webview-* $A/data/app/com.android.webview-*
	for p in $A/data/misc/undroid-webview.path $A/data/system/environ/classpath $A/data/app/*/com.android.webview-* $A/data/app/com.android.webview-*; do
		{ [ -e "$p" ] || [ -L "$p" ]; } && { echo "untrusted scrub failed: $p"; exit 4; }
	done
fi
# With the real apexd, /apex starts empty (init mounts its tmpfs there).
[ "${FAKE_APEXD:-0}" = 1 ] || { umount $A/apex 2>/dev/null; umount $A/apex 2>/dev/null; }

# GSIs boot on a device's vendor partition: vendor.img (android-vendor.sh,
# from the AOSP emulator image) when attached as /dev/wdc, else the least
# that init and the property service read.
if ! mountpoint -q $A/vendor && blkid /dev/wdc 2>/dev/null | grep -q 'LABEL="vendor"'; then
	mount -o ro /dev/wdc $A/vendor
	echo "vendor: $(sed -n 's/^ro.vendor.build.fingerprint=//p' $A/vendor/build.prop)"
fi
if ! mountpoint -q $A/vendor; then
	mount -t tmpfs -o mode=755 tmpfs $A/vendor
	mkdir -p $A/vendor/etc/init $A/vendor/etc/selinux $A/vendor/lib64 $A/vendor/bin
	cat > $A/vendor/build.prop <<-EOF
	ro.vndk.version=33
	ro.board.api_level=33
	ro.product.vendor.device=unkernel
	ro.product.vendor.model=unkernel
	ro.product.vendor.name=unkernel
	ro.product.vendor.brand=unkernel
	ro.product.vendor.manufacturer=unkernel
	ro.vendor.build.version.sdk=33
	# kwemu runs AArch64 only: a 64-bit-only device (no 32-bit zygote, no
	# compat mmap entropy for init to set). init imports init.\${ro.zygote}.rc
	# and Waydroid ships init.zygote64_32.rc, not init.zygote64.rc.
	ro.vendor.product.cpu.abilist=arm64-v8a
	ro.vendor.product.cpu.abilist32=
	ro.vendor.product.cpu.abilist64=arm64-v8a
	ro.zygote=zygote64_32
	ro.apex.updatable=false
	EOF
	# Vendor's half of the SELinux policy, which init's selinux_setup
	# compiles with the platform's (secilc): no vendor types or rules. The
	# platform's mapping/33.0.cil already declares the versioned attributes.
	V=$A/vendor/etc/selinux
	echo 33.0 > $V/plat_sepolicy_vers.txt
	for f in plat_pub_versioned.cil vendor_sepolicy.cil vendor_file_contexts vendor_property_contexts \
		vendor_seapp_contexts vendor_service_contexts vendor_hwservice_contexts; do : > $V/$f; done
	echo '<?xml version="1.0" encoding="utf-8"?><policy></policy>' > $V/vendor_mac_permissions.xml
fi
if [ -f $A/vendor/etc/init/redroid.common.rc ]; then
	mountpoint -q $A/etc || mount --bind $A/system/etc $A/etc
	# redroid drops Docker's host input nodes; here /dev/input holds the
	# guest's own (kwinput), shared with Alpine through devtmpfs. Its mkdir
	# chmods the /ipc tmpfs mounted below, which stays the composer's
	# (system:graphics, 0775): an app could otherwise take hwcomposer.sock
	RC=$A/vendor/etc/init/redroid.common.rc
	if grep -q 'rm -rf /dev/input' $RC; then
		{
			sed -e '/rm -rf \/dev\/input/d' -e 's:^\( *mkdir /ipc\) 0777$:\1 0775 system graphics:' $RC
			# redroid turns Codec2, Android's only audio and video codecs, off
			# at early-init unless the kernel has a DMA heap
			# (/dev/dma_heap/system), which this one lacks: turn them back on
			# (init runs after early-init), with buffers from gralloc. Pool
			# mask bits: ION 16, BUFFERQUEUE 18, BLOB 19
			printf '%s\n' '' 'on init' '    setprop debug.stagefright.ccodec 4' \
				"    setprop debug.stagefright.c2-poolmask $((1 << 16 | 1 << 18 | 1 << 19))"
		} > /tmp/redroid.common.rc
		mount --bind /tmp/redroid.common.rc $RC
	fi
	# ... and ueventd does not coldboot (ro.cold_boot_done=true), so its
	# ueventd.rc rule for them (0660 root input) is applied here: EventHub
	# opens them through the input group (AID_INPUT)
	for e in /dev/input/event*; do
		[ -c "$e" ] && chown 0:1004 "$e" && chmod 0660 "$e"
	done
	[ -c /dev/video0 ] && chown 1000:1006 /dev/video0 && chmod 0660 /dev/video0
	# Sound: the page plays the sound card (kwsnd) with Web Audio. redroid's
	# primary audio HAL plays nothing; audio_hw.c (docker/audio) plays the
	# card's OSS device, which audioserver opens through the audio group
	# (AID_AUDIO)
	for s in /dev/dsp /dev/snd/*; do
		[ -c "$s" ] && chown 0:1005 "$s" && chmod 0660 "$s"
	done
	HAL=$A/vendor/lib64/hw/audio.primary.default.so
	if [ -c /dev/dsp ] && [ -f /mnt/host/audio.primary.undroid.so.gz ] && [ -f $HAL ] && ! grep -q " $HAL " /proc/mounts; then
		gunzip -c /mnt/host/audio.primary.undroid.so.gz > /tmp/audio.primary.so && chmod 644 /tmp/audio.primary.so &&
			mount --bind /tmp/audio.primary.so $HAL
	fi
	if [ "${UNDROID_TV:-0}" = 1 ]; then
		# The guest kernel lacks WAKE_ALARM. Without the health HAL, BatteryService waits forever.
		health=$A/vendor/etc/init/android.hardware.health-service.example.rc
		sed 's/capabilities WAKE_ALARM BLOCK_SUSPEND/capabilities BLOCK_SUSPEND/' "$health" > /tmp/tv-health.rc &&
			mount --bind /tmp/tv-health.rc "$health"
		# Waydroid's system RC overrides vendor services. Use the attached redroid HALs.
		waydroid=$A/system/etc/init/init.waydroid.rc
		awk '/^(service |on |import )/ { skip = ($1 == "service" && $2 ~ /^vendor\./) } !skip' "$waydroid" > /tmp/tv-vendor.rc &&
			mount --bind /tmp/tv-vendor.rc "$waydroid"
	fi
	# slow emulated hardware: the framework scales its watchdog and ANR
	# timeouts by ro.hw_timeout_multiplier (as Cuttlefish and the emulator do).
	# adbd listens on vsock only: with no listen address it also opens
	# tcp:5555, which every app could use (ro.adb.secure=0)
	VP=$A/vendor/build.prop
	if [ "${UNDROID_TV:-0}" = 1 ]; then
		{ cat "$VP"; printf '%s\n' ro.hardware.egl=mesa ro.hardware.gralloc=gbm gralloc.gbm.device=/dev/dri/card0; } > /tmp/tv-graphics.prop
		mount --bind /tmp/tv-graphics.prop "$VP"
	fi
	if ! grep -q '^ro.hw_timeout_multiplier=' $VP; then
		{ cat $VP; printf '%s\n' ro.hw_timeout_multiplier=10 ro.zygote.disable_gl_preload=1 \
			service.sf.prime_shader_cache=0 ro.surface_flinger.supports_background_blur=0 \
			service.adb.listen_addrs=vsock:5555; } > /tmp/vendor-build.prop
		mount --bind /tmp/vendor-build.prop $VP
	fi
	# The screen: with a client on /ipc/hwcomposer.sock, redroid's composer
	# composes with GLES and hands it each frame; redroid-scanout (vendor.img,
	# run here in Alpine) shows them with KMS on card0, whose DRM master it
	# must be before Mesa opens it; it exits 0 once it is and keeps serving
	# in the background (one left from an earlier run still holds master and
	# reconnects to the new composer). Host GPU mode (Mesa's virgl on card0)
	# needs the host's 3D (the browser's WebGL 2): redroid's Mesa has no
	# software driver. Without it (Node), guest mode renders with ANGLE on
	# SwiftShader's Vulkan. Android's size is card0's mode: its buffer is
	# shown unscaled and the touchscreen spans the display. sysfs lists the
	# modes once the DRM master (redroid-scanout) has probed the connector.
	SCANOUT=$A/vendor/bin/redroid-scanout
	STREAM=
	if [ "${ANDROID_DISPLAY:-1}" != 0 ] && [ -c /dev/dri/card0 ] && [ -x $SCANOUT ] && [ -d $A/ipc ] &&
		{ mountpoint -q $A/ipc || mount -t tmpfs -o mode=0775,uid=1000,gid=1003 tmpfs $A/ipc; }; then
		if [ -z "${REDROID_GPU_MODE:-}" ]; then
			REDROID_GPU_MODE=guest
			$SCANOUT --has-3d /dev/dri/card0 && REDROID_GPU_MODE=host
		fi
		# uinputd (VNC's touch input) needs /dev/uinput, which this kernel has
		# not, and each of its restarts restarts zygote; touch is kwinput's
		UI=$A/vendor/etc/init/uinputd.rc
		if grep -q 'start vendor.uinputd' $UI; then
			grep -v 'start vendor.uinputd' $UI > /tmp/uinputd.rc
			mount --bind /tmp/uinputd.rc $UI
		fi
		MODE=
		if pidof redroid-scanout >/dev/null ||
			$SCANOUT /dev/dri/card0 $A/ipc/hwcomposer.sock </dev/null >/tmp/scanout.log 2>&1; then
			for m in /sys/class/drm/card0-*/modes; do
				[ -z "$MODE" ] && [ -r "$m" ] && read -r MODE < "$m"
			done
			[ -n "$MODE" ] || echo "redroid: no display, card0 lists no mode"
		else
			echo "redroid: no display, redroid-scanout failed: $(tail -n 1 /tmp/scanout.log)"
		fi
		case "$MODE" in
		[0-9]*x[0-9]*)
			REDROID_WIDTH=${MODE%%x*}
			REDROID_HEIGHT=${MODE#*x}
			STREAM=androidboot.use_redroid_stream=1
			[ "$REDROID_GPU_MODE" != host ] || STREAM="$STREAM androidboot.redroid_gpu_node=/dev/dri/card0"
			echo "redroid: display through redroid-scanout, ${MODE}"
			;;
		esac
	fi
	# redroid's ipconfigstore gives eth0's static configuration this DNS
	# server, else 8.8.8.8, which the Wisp relay cannot reach (no UDP); the
	# SDK's user-mode network answers DNS at 10.0.2.3
	NET="androidboot.redroid_net_ndns=1 androidboot.redroid_net_dns1=10.0.2.3"
	: "${INIT_STAGE:=second_stage androidboot.hardware=redroid androidboot.use_memfd=1 androidboot.redroid_gpu_mode=${REDROID_GPU_MODE:-guest} androidboot.redroid_width=${REDROID_WIDTH:-540} androidboot.redroid_height=${REDROID_HEIGHT:-960} androidboot.redroid_dpi=${REDROID_DPI:-240} $NET $STREAM}"
	echo "redroid: init $INIT_STAGE"
fi
# apexd mounts each APEX on a loop + device-mapper device, and init mounts a
# tmpfs on /apex first. Stand in for apexd: mount the pre-assembled apex.img
# (/dev/wdc) on /apex in whichever mount namespace it runs in, and report the
# state init waits for.
if [ "${FAKE_APEXD:-0}" = 1 ] && ! grep -q " $A/system/bin/apexd " /proc/mounts; then
	cat > /tmp/apexd <<-EOF
	#!/system/bin/sh
	echo "fake apexd \$*" > /dev/kmsg
	if [ ! -e /apex/com.android.runtime ]; then
		[ -b /dev/block/apeximg ] || mknod /dev/block/apeximg b $(tr : ' ' < /sys/class/block/wdc/dev)
		mount -t ext4 -o ro,nodev,nosuid /dev/block/apeximg /apex > /dev/kmsg 2>&1
	fi
	case "\$1" in
	--bootstrap|--otachroot-bootstrap|--unmount-all|--snapshotde|--vm) exit 0 ;;
	esac
	setprop apexd.status starting
	setprop apexd.status activated
	setprop apexd.status ready
	exit 0
	EOF
	chmod 755 /tmp/apexd
	mount --bind /tmp/apexd $A/system/bin/apexd
fi
# Bring-up: SELinux stays permissive through the kernel's selinux_permissive
# boot parameter (a user build's init sets enforcing; the write is ignored).
for d in metadata cache mnt; do mountpoint -q $A/$d || mount -t tmpfs tmpfs $A/$d; done
# kwemu runs AArch64 only. Waydroid's system has no init.zygote64.rc, only
# init.zygote64_32.rc (ro.zygote=zygote64_32): keep its primary, 64-bit
# zygote and drop the 32-bit secondary (init.rc's `start zygote_secondary`
# then names no service, which init only logs).
Z=$A/system/etc/init/hw/init.zygote64_32.rc
if [ -f $Z ] && ! grep -q "^# unkernel" $Z; then
	{ echo "# unkernel: the 64-bit zygote only"; sed '/^service zygote_secondary/,$d' $Z; } > /tmp/init.zygote64_32.rc
	mount --bind /tmp/init.zygote64_32.rc $Z
fi
# init imports /system/etc/init/hw/init.${ro.zygote}.rc. The 32-bit strip set
# ro.zygote=zygote64, and Waydroid has no init.zygote64.rc, so the zygote
# service was never defined (surfaceflinger still starts). Point the property
# back at the rc above. ro.* is fixed by the first definition, which is this
# build.prop.
i=0
[ -f $A/system/etc/init/hw/init.zygote64.rc ] ||
for prop in $A/vendor/build.prop $A/system/build.prop $A/build.prop; do
	[ -f "$prop" ] || continue
	grep -q '^ro\.zygote=zygote64$' "$prop" || continue
	i=$((i + 1))
	sed 's/^ro\.zygote=zygote64$/ro.zygote=zygote64_32/' "$prop" > /tmp/zygote-prop.$i
	mount --bind /tmp/zygote-prop.$i "$prop"
	echo "ro.zygote: zygote64_32 (${prop#$A})"
done
# ... and no 32-bit BoringSSL self-tests (their failure reboots the device)
R=$A/system/etc/init/hw/init.rc
if grep -q "exec_start boringssl_self_test.*32" $R; then
	sed '/exec_start boringssl_self_test.*32$/d' $R > /tmp/init.rc
	mount --bind /tmp/init.rc $R
fi
# Waydroid's audio HAL services are 32-bit: the HAL runs in audioserver
# instead (passthrough; waydroid-vendor.sh), and these do nothing: true, run
# once, no restarts (each restart of theirs restarts audioserver).
# init.waydroid.rc defines them (a vendor rc may not override a system one).
W=$A/system/etc/init/init.waydroid.rc
if [ -f $W ] && grep -q "^service vendor.audio-hal" $W; then
	awk '/^service /{audio = ($2 ~ /^vendor\.audio-hal/)}
		audio && /^service /{print "service " $2 " /system/bin/true"; print "    oneshot"; next}
		audio && /^ *(onrestart|oneshot|interface)/{next}
		{print}' $W > /tmp/init.waydroid.rc
	mount --bind /tmp/init.waydroid.rc $W
fi
# Update the saved home before Launcher3 reads it, using its own UID.
home=/data/data/com.android.launcher3/databases
aurora=$A/system/product/etc/init/aurora.rc
if [ "${UNDROID_UNTRUSTED_DATA:-0}" != 1 ] && [ -f "$aurora" ] && [ -f "$A/system/product/app/FDroid/FDroid.apk" ] &&
	[ -f "$A$home/launcher_4_by_4.db" ] && [ ! -e "$A$home/.undroid-fdroid-home" ]; then
	uid=$(stat -c %u "$A$home/launcher_4_by_4.db")
	if [ "$uid" -ge 10000 ] && [ "$uid" -le 19999 ] && cp /mnt/host/android-fdroid-home.sh "$A/dev/undroid-fdroid-home.sh"; then
		{ cat "$aurora"; printf '\non post-fs-data\n    exec u:r:shell:s0 %s %s -- /system/bin/logwrapper /system/bin/sh /dev/undroid-fdroid-home.sh\n' "$uid" "$uid"; } > /tmp/aurora-home.rc
		mount --bind /tmp/aurora-home.rc "$aurora"
	fi
fi
# Overlay the launcher helper: never delete live widgets; only drop a gutted DB.
U=$A/system/etc/init/undroid-launcher.rc
if [ -f $U ]; then
	cat > /tmp/undroid-launcher.rc <<'EOF'
on post-fs-data
    exec -- /system/bin/sh /system/bin/undroid-fix-launcher.sh
EOF
	mount --bind /tmp/undroid-launcher.rc $U
fi
if [ -x $A/system/bin/sh ]; then
	cat > /tmp/undroid-fix-launcher.sh <<'EOF'
#!/system/bin/sh
for db in \
	/data/data/com.android.launcher3/databases/launcher_4_by_5.db \
	/data/user_de/0/com.android.launcher3/databases/launcher_4_by_5.db \
	/data/data/com.android.launcher3/databases/launcher.db
do
	[ -f "$db" ] || continue
	if /system/bin/sqlite3 "$db" ".tables" 2>/dev/null | grep -q workspaceScreens; then
		continue
	fi
	rm -f "$db" "$db-wal" "$db-shm" "$db-journal"
done
exit 0
EOF
	mount --bind /tmp/undroid-fix-launcher.sh $A/system/bin/undroid-fix-launcher.sh 2>/dev/null || true
fi
# Waydroid only: the 32-bit strip removed programs its init still names
# (mediaserver, drmserver, the Waydroid composer and camera HALs). init
# restarts a missing program for the whole boot. APEX bins live under /apex,
# empty until init mounts it, so only /system and /vendor are checked. A stub
# keeps `updatable`: init lets an APEX replace only an updatable service (adbd
# lives in com.android.adbd).
n=0
[ -f $A/vendor/etc/init/redroid.common.rc ] ||
for rc in $A/system/etc/init/*.rc $A/system/etc/init/hw/*.rc; do
	[ -f "$rc" ] || continue
	out=/tmp/rc-missing.${rc##*/}
	awk -v root="$A" '
		function gone(bin) {
			if (bin !~ /^\/(system|vendor)\//) return 0
			return system("[ -e " root bin " ]") != 0
		}
		/^service / {
			if (gone($3)) {
				print "service " $2 " /system/bin/true"
				print "    oneshot"
				skip = 1
				next
			}
			skip = 0
			print
			next
		}
		skip && /^[ \t]/ { if ($1 == "updatable") print "    updatable"; next }
		{ skip = 0; print }
	' "$rc" > "$out"
	if ! cmp -s "$rc" "$out"; then
		mount --bind "$out" "$rc"
		n=$((n + 1))
	fi
done
[ "$n" = 0 ] || echo "rc: $n file(s) with missing programs replaced"
dmesg -c >/dev/null
# keep kernel messages off the console (read with dmesg below); KMSG=1:
# on it (init's log survives a crash of the machine)
[ "${KMSG:-0}" = 1 ] || dmesg -n 1

if [ "${REPORT:-1}" = 0 ]; then
	echo "=== starting init second_stage (waiting until init exits)"
else
	echo "=== starting init second_stage (waiting ${WAIT}s)"
fi
# In its own PID namespace init is PID 1, as it expects, and its reboot()
# ends that namespace instead of the machine. In its own mount namespace
# /android becomes the real root (pivot_root, as a first-stage init does):
# a chroot would not survive init's setns() into its mount namespaces, and
# paths would then read /android/... (zygote's fd allowlist rejects them).
# The old root goes under /debug_ramdisk (a tmpfs here), which Android's
# init detaches early in its boot (taking the old root with it). Not under
# /mnt: vold unmounts every mount there at start, and the old root is busy,
# so it retried for 20 s while init waited on vdc.
mountpoint -q $A/debug_ramdisk || mount -t tmpfs -o mode=755 tmpfs $A/debug_ramdisk
mkdir -p $A/debug_ramdisk/.oldroot
# Android's VINTF check (Build.isBuildConsistent; else "There's an internal
# problem with your device") wants a kernel release and options from its
# compatibility matrix that this kernel is not: /proc/config.gz gets a config
# that has them (android-kconfig.py; kernel option PROC_CONFIG_GZ_WRITABLE),
# and Android's own UTS namespace a release it lists (UTS_NS_OSRELEASE). The
# rest of the system still sees the real release.
RELEASE=${ANDROID_KERNEL_RELEASE:-5.4.250-unkernel}
# eth0 keeps the address the base system gave it (10.0.2.15/24): redroid's
# EthernetService configures eth0 as STATIC from it. Without an address,
# NetworkStack's IpClient crashes on a null LinkAddress and takes
# system_server down with it ("Lost network stack"), so Android never boots.
[ -f /mnt/host/android-kernel-config.gz ] && [ -w /proc/config.gz ] &&
	cat /mnt/host/android-kernel-config.gz > /proc/config.gz
# Wayland relay (wlandr): when the host offers /dev/kwshm (browser with wland),
# run wlandr in Alpine outside Android's namespaces and expose its socket at
# /dev/wayland/wayland-0 inside Android for hwcomposer.unkernel.so.
if [ "${ANDROID_WAYLAND:-1}" != 0 ] && [ -c /dev/kwshm ] && [ -x $A/vendor/bin/wlandr ]; then
	AID_SYSTEM=1000 AID_GRAPHICS=1003
	mkdir -p $A/dev/wayland
	chown $AID_SYSTEM:$AID_GRAPHICS $A/dev/wayland
	chmod 0750 $A/dev/wayland
	wflags="--link vsock:2:1023 --buffers kwshm --link-on-demand --display wayland-0"
	[ -c /dev/dri/renderD128 ] && wflags="$wflags --dmabuf virtgpu:/dev/dri/renderD128 --no-fence-wait"
	XDG_RUNTIME_DIR=$A/dev/wayland $A/vendor/bin/wlandr $wflags </dev/null >/tmp/wlandr.log 2>&1 &
	w=0
	while [ $w -lt 30 ] && [ ! -S $A/dev/wayland/wayland-0 ]; do sleep 0.1; w=$((w + 1)); done
	if [ -S $A/dev/wayland/wayland-0 ]; then
		chown $AID_SYSTEM:$AID_GRAPHICS $A/dev/wayland/wayland-0
		chmod 0660 $A/dev/wayland/wayland-0
		echo "wlandr: ready ($wflags)"
	else
		echo "wlandr: socket did not appear ($(tail -3 /tmp/wlandr.log 2>/dev/null))"
	fi
fi
# init's fatal path (a critical service crashing in a loop) ends with
# sysrq "c", which would crash the whole machine: in Android's namespace
# /proc/sysrq-trigger is a null node on Alpine's /tmp (nodev: writes fail).
# Its own node, not /dev/null: init.rc makes it root:system 0220.
rm -f /tmp/sysrq-null && mknod -m 666 /tmp/sysrq-null c 1 3
# init sets ro.boottime.init from FIRST_STAGE_STARTED_AT, boot clock in ns:
# here the start of the init below (/proc/uptime counts the boot clock).
STARTED_AT=$(awk '{printf "%.0f", $1 * 1e9}' /proc/uptime)
# After the pivot only shell built-ins run: Alpine's programs are under the
# old root, and Android's need the linker in /apex, empty until init mounts
# it. So init's environment is cleared before (env -i, with Alpine's PATH for
# the steps up to the pivot), and after it the shell unsets its own variables.
env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin unshare -p -f -m -u sh -c "{ [ -w /proc/sys/kernel/osrelease ] && echo $RELEASE > /proc/sys/kernel/osrelease || true; } &&
	mount --make-rprivate / && mount -t proc proc $A/proc && mount --bind /tmp/sysrq-null $A/proc/sysrq-trigger && cd $A &&
	pivot_root . debug_ramdisk/.oldroot && cd / && unset OLDPWD PWD SHLVL &&
	export PATH=/system/bin FIRST_STAGE_STARTED_AT=$STARTED_AT &&
	exec /system/bin/init ${INIT_STAGE:-selinux_setup}" </dev/null >/tmp/init.out 2>&1 &
INIT=$!
/mnt/host/android-verify-watch.sh </dev/null >/tmp/verify-watch.log 2>&1 &
if [ "${REPORT:-1}" = 0 ]; then
	wait $INIT
	ended=$?
	last=$(tail -n 1 /tmp/init.out)
	echo "android-init.sh: Android's init ended (exit $ended)${last:+: $last}"
	exit 1
fi
i=0
while [ $i -lt $WAIT ] && kill -0 $INIT 2>/dev/null; do sleep 5; i=$((i + 5)); done
kill -0 $INIT 2>/dev/null && echo "=== init still running after ${i}s" || echo "=== init exited after ${i}s"
echo "=== init stdout/stderr:"; tail -20 /tmp/init.out
echo "=== kernel log (init):"; dmesg | grep -vE "audit|EXT4|erofs" | tail -${LOG_LINES:-60}
echo "=== processes:"; ps -o pid,user,stat,args | grep -vE "\[|ps -o|grep|sleep|-sh$" | cut -c1-120 | tail -40
echo "=== selinux enforce: $(cat $A/sys/fs/selinux/enforce 2>/dev/null)"


# Inside init's mount namespace and root (where apexd mounted the APEXes).
IPID=$(ps -o pid,args | awk '$2 == "/system/bin/init" && $3 == "second_stage" {print $1; exit}')
CH="$(command -v nsenter) -t $IPID -m -p -r -w"
echo "=== properties:"; $CH /system/bin/getprop 2>&1 | grep -E "init.svc\.|sys.boot_completed|ro.build.version.sdk|apexd.status" | head -${PROP_LINES:-60}
echo "=== binder services:"; timeout 10 $CH /system/bin/cmd -l 2>&1 | grep -v ld.config | tr '\n' ' ' | fold -w 150; echo
echo "=== crashes (logcat -b crash):"; timeout 10 $CH /system/bin/logcat -d -b crash 2>/dev/null | grep -v ld.config | head -${CRASH_LINES:-60}
echo "=== tombstones:"; ls $A/data/tombstones 2>/dev/null | head
for t in $A/data/tombstones/tombstone_0?; do
	[ -f "$t" ] || continue
	echo "--- ${t##*/}"
	grep -E "^Cmdline|^signal|^Abort message|^Cause|^      #0[0-7]" "$t" | cut -c1-190
done
echo "=== logcat errors:"; timeout 10 $CH /system/bin/logcat -d '*:E' 2>/dev/null | grep -v ld.config | tail -${ERR_LINES:-40}
# ART: run a dex in the booted system, with the class paths init got from
# derive_classpath and the linker namespaces linkerconfig generated.
if [ -f /mnt/host/hello.dex ]; then
	cp /mnt/host/hello.dex $A/data/local/tmp/
	echo "=== ART (dalvikvm64 Hello, interpreter then JIT):"
	for jit in false true; do
		s=$(date +%s%N)
		# shellcheck disable=SC2046
		env -i PATH=/system/bin ANDROID_ROOT=/system ANDROID_DATA=/data ANDROID_ART_ROOT=/apex/com.android.art \
			ANDROID_I18N_ROOT=/apex/com.android.i18n ANDROID_TZDATA_ROOT=/apex/com.android.tzdata \
			$(sed -n 's/^export \([A-Z_]*\) \(.*\)/\1=\2/p' $A/data/system/environ/classpath) \
			$CH /apex/com.android.art/bin/dalvikvm64 -Xusejit:$jit -cp /data/local/tmp/hello.dex Hello 2>&1 | tail -5
		echo "rc=$? jit=$jit $(( ($(date +%s%N) - s) / 1000000 )) ms"
	done
fi
