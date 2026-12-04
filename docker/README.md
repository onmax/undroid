# Android on unkernel: build and bring-up

## From a fresh clone to a booting page

```sh
pnpm install                # Node 24.2 or newer
pnpm run fetch-alpine       # Alpine, as distros/alpine.erofs
pnpm run fetch-images       # the built files in run/, as images.json pins them
pnpm run dev                # serves http://127.0.0.1:8788/ and opens it
```

`pnpm run dev` lists any file still missing. To build the kernel and the
images yourself instead of downloading them, read on: Build below, then the
last block of "Android 16: redroid and microG", which lists what goes in `run/`.

unkernel's `kernel/build.sh` needs a Linux host, so the kernels are built in
Docker (Colima). The source and build outputs live in the Docker volume
`unkernel-work` (the kernel tree needs a case-sensitive file system).

## Build

```sh
# image: Ubuntu 24.04, clang 22, Zig 0.16, Node 24 (as upstream's release CI)
docker build -f docker/kernel-build.Dockerfile -t undroid-kernel-build docker

# first time: unkernel's source, at the commit this package pins (the suffix
# of the unkernel version in package.json), then the toolchain, the kernel
# and the base initramfs (~30-40 min on 4 CPUs)
git clone --filter=blob:none https://github.com/pithings/unkernel.git .build/unkernel-src
git -C .build/unkernel-src checkout b033dc7
docker volume create unkernel-work
docker run --rm -v "$PWD/.build/unkernel-src:/host:ro" -v unkernel-work:/src undroid-kernel-build \
  rsync -a --exclude node_modules /host/ /src/
docker run --rm -v unkernel-work:/src undroid-kernel-build bash -c \
  'zig build -Dkwemu-jit=true && KW_SMP=0 kernel/build.sh kernel && KW_SMP=0 kernel/build.sh base'

# apply our patches and build the three kernels
docker run --rm -v unkernel-work:/src -v "$PWD/patches:/p:ro" undroid-kernel-build bash -c \
  'git -C vendor/src/linux-wasm-kernel -c user.name=undroid -c user.email=undroid@localhost \
     am /p/kernel/*.patch && git apply /p/unkernel/*.patch &&
   KW_SMP=0 kernel/build.sh kernel && kernel/build.sh android && kernel/build.sh android-smp'
```

Three kernels come out of the same tree. The page boots the SMP Android one
(`kernel.wasm` in `run/`):

| Kernel | Config | Output | Size (lowered / gzip -9) |
| --- | --- | --- | --- |
| default (the page's, Linux distros) | `kw_defconfig` | `vendor/build/kernel/vmlinux32.wasm` | 8.29 MB / 2.73 MB, as upstream |
| Android | `kw_defconfig` + `kw_android.config` | `vendor/build/kernel-android/vmlinux32.wasm` | 10.75 MB / 3.59 MB |
| Android SMP (the page's Android) | `kw_defconfig` + `kw_smp.config` + `kw_android.config` + `kw_android_smp.config` | `vendor/build/kernel-android-smp/vmlinux32.wasm` | not measured |

The patches:

- `patches/unkernel/0001`: kwemu top-byte-ignore (bionic tags heap pointers;
  only the TLB-miss path changes, so untagged code runs as before).
- `patches/unkernel/0002`: `kernel/build.sh android` and `kernel/build.sh android-smp`.
- `patches/kernel/0001-0003` (all the kernels): a park point for kauditd, the
  tagged-address ABI, `mmap_rnd_compat_bits` and efficient unaligned access.
- `patches/kernel/0004`: the `selinux_permissive` boot parameter (writes to
  `/sys/fs/selinux/enforce` succeed and change nothing).
- `patches/kernel/0005`: `kw_android.config`: binder/binderfs, eBPF, SELinux
  (default LSM), audit, cgroup controllers, `ANON_VMA_NAME`, IPv6 with policy
  routing, netfilter (legacy iptables and ip6tables tables, the matches and
  targets netd uses, XFRM for `-m policy`), socket destroy, tc with BPF.
- `patches/kernel/0006`: `xt_quota2`, from Android's common kernel.
- `patches/kernel/0007`: virtio-gpu scans out XBGR8888 and ABGR8888.
- `patches/kernel/0008-0009`: `UTS_NS_OSRELEASE` (the release is writable in a
  UTS namespace) and `PROC_CONFIG_GZ_WRITABLE` (userspace writes `/proc/config.gz`).
- `patches/kernel/0010`: `kwinput.touch=1`, the tablet as a touchscreen.
- `patches/kernel/0011`: `kw_android.config` drops `BPF_CGDEV_ONLY`, for full eBPF.
- `patches/kernel/0012-0013`: the memfd ashmem ioctl shim and its config.
- `patches/kernel/0014-0015`: interpreted BPF programs reported as JIT-compiled,
  and `BPF_INTERP_AS_JIT` in `kw_android.config`.
- `patches/kernel/0016`: `kw_android_smp.config`, cpuset v1 for Android 16.

No new wasm imports in either kernel.

## Android 13 images

The Android 13 graphics work put hwcomposer.unkernel, our composer module,
in the vendor image, and its source is not in this repo. Graphics (step 4)
and the Waydroid images below record that work; they cannot be rebuilt
from here.

- System: the arm64 GSI, `system.img` from
  `aosp_arm64-exp-TQ3A.230805.001.A3-10454027-66e107ed.zip` (sha256
  `66e107edaf84b74ba1572be9a4216bf7ae45b3b7f0b516ba2b7aa365ba763905`, from
  developer.android.com/topic/generic-system-image/releases).
- Vendor: the vendor partition of the AOSP emulator image
  `arm64-v8a-33_r02.zip` (sha1 `69883e92b77f8705af135ee86e1d87589f8f113e`,
  dl.google.com/android/repository/sys-img/android/): same VNDK 33, software
  HALs (KeyMint, gatekeeper, health, power, ...), a device manifest and a
  vendor SELinux policy. Extract the GPT partition named `vendor` as
  `emu-vendor.img`, then `android-vendor.sh emu-vendor.img vendor.img` edits
  it with debugfs (keeping SELinux labels): `ro.zygote=zygote64` (kwemu runs
  AArch64 only), `ro.apex.updatable=false` (the GSI's flattened APEXes),
  `ro.crypto.state=unencrypted`, an empty `fstab.ranchu`, and
  `/etc/init/unkernel.rc`, which disables what cannot run yet (surfaceflinger
  and the composer: no OpenGL ES driver; the emulator HALs that need its
  virtual devices) so their deaths do not restart zygote.

Both go in the volume as `android/system.img` and `android/vendor.img`.

## Boot

```sh
docker run --rm -v unkernel-work:/src -v "$PWD/distros:/distros:ro" -v "$PWD/docker:/host:ro" \
  undroid-kernel-build node js/cli.ts --kernel vendor/build/kernel-android/vmlinux32.wasm \
  --distro /distros/alpine.erofs \
  --disk android/system.img:ro --disk android/vendor.img:ro \
  --append "printk.devkmsg=on log_buf_len=16M selinux_permissive androidboot.hardware=ranchu" \
  --mount /host:/mnt/host:ro --user root --mem 2048 --no-net --timeout 600 \
  --input 'sleep 1; /mnt/host/android-init.sh 240; /mnt/host/android-status.sh; poweroff\n'
```

The guest is Alpine. `android-init.sh` assembles the Android root (system.img,
vendor.img, `/dev`, binderfs, `/data` on tmpfs), then in new PID and mount
namespaces makes it the real root (`pivot_root`) and execs Android's
`init selinux_setup`: init compiles and loads the SELinux policy (permissive,
`selinux_permissive`), then runs its second stage as PID 1 (its reboot ends
only the namespace). The script then reports init's log, processes,
properties, binder services, crashes and tombstones, and runs `hello.dex`
(`make-hello-dex.py`) on ART.

Inspection scripts (run in the guest after `android-init.sh`; they enter
init's namespaces with `nsenter -t <init> -m -p -u -r -w`, except
`android-restarts.sh`, which reads dmesg): `android-status.sh`
(Java processes, zygote and system_server log), `android-ss.sh` (the first
system_server's log), `android-restarts.sh` (service deaths and onrestart
actions), `android-netd.sh` (netd's log), `android-cycle.sh` (one zygote
cycle). `android-chroot.sh` and `android-apex.py` run Android binaries
without init (an earlier stage of the bring-up). `android-smoke.c` checks
binder, eBPF and SELinux from a plain Linux guest on the Android kernel.

## Status (2026-11-30)

- init boots through all stages; apexd, linkerconfig, derive_classpath,
  bpfloader (every BPF program), logd, servicemanager, hwservicemanager,
  vold, keystore2 with the software KeyMint, netd (full iptables and
  ip6tables setup), statsd and about 25 vendor HALs run.
- zygote64 preloads 16,430 classes in about 4.5 s and forks system_server,
  which starts its bootstrap services (ActivityManager, PowerManager,
  ThermalManager, Lights, ...) and then waits in DisplayManagerService for
  SurfaceFlinger. Its watchdog restarts it while it waits.
- Graphics (step 4, 2026-12-01): first light. surfaceflinger renders the
  boot animation (Mesa llvmpipe in Node) and our composer shows it on
  virtio-gpu through KMS; `{fb=FILE}` captures it.
- ART runs Java: `dalvikvm64 -cp hello.dex Hello`, interpreter and JIT.
- Tests: kwtest gives the same result on both kernels as on the stock one
  (`vregs` fails on all three under Docker: preemption timing); `zig build
  test` passes; Alpine and snapshots work on both kernels. A park cycle
  right after running a binary from a 9p `--mount` returns EBUSY on the stock
  kernel too (a kworker in D state).

## Graphics (step 4)

- Waydroid's LineageOS 20 arm64 vendor image
  (`lineage-20.0-20261022-MAINLINE-waydroid_arm64-vendor.zip`, sha256
  `89d5fb9a5c977adcc9fc7755483d3762c397b9c8579524f9d1df052b51c83fb3`, from
  ota.waydro.id) gives Mesa 26.0.8 (EGL/GLES; virgl, llvmpipe), LLVM 22,
  libdrm and the minigbm gralloc (allocator and mapper 4.0, gbm_mesa).
  `android-deps.py` lists what they need.
- hwcomposer.unkernel, our HWC2 module (composer 2.1 to 2.4): one
  display from the virtio-gpu connector; surfaceflinger composes everything
  with GLES (client composition); the client target is shown with KMS on
  /dev/dri/card0. virtio-gpu scans out only XRGB8888/ARGB8888 and
  surfaceflinger renders RGBA, so the module copies each frame with R and B
  swapped into one of two XRGB8888 dumb buffers. Vsync is a 60 Hz timer.
- What it took on the Android side (android-vendor.sh): `ro.hardware.egl=mesa`,
  `ro.hardware.gralloc=minigbm`, `ro.hardware.hwcomposer=unkernel`,
  `gralloc.gbm.device=/dev/dri/card0` (Mesa's GBM falls back to kms_swrast
  and dumb buffers there; renderD128 needs 3D, which Node has not), the
  allocator started only after the composer holds card0 (DRM master),
  `sys.use_memfd=true` after init.rc's post-fs-data (no ashmem in mainline
  kernels: composer FMQs fail without it), `service.sf.prime_shader_cache=0`.

## Home screen (2026-12-01)

Android 13 boots to Launcher3 on the SMP Android kernel, 4 CPUs, in about
5 minutes (Node in Docker on Colima, software rendering):

```sh
kernel/build.sh android-smp     # kw_defconfig + kw_smp.config + kw_android.config + kw_android_smp.config
# data.img: a 4 GB sparse ext4 labelled "data" (persistent /data)
node js/cli.ts --kernel vendor/build/kernel-android-smp/vmlinux32.wasm --cpus 4 \
  --distro .../alpine.erofs --disk android/system.img:ro --disk android/vendor-gfx.img:ro \
  --disk android/data.img --gpu --display=540x960 --sound \
  --append "printk.devkmsg=on log_buf_len=16M selinux_permissive androidboot.hardware=ranchu" ...
```

What the boot needed beyond step 4's graphics (all in android-vendor.sh and
android-chroot.sh unless noted):

- no boot animation (`debug.sf.nobootanimation=1`): its 60 fps of software
  rendering starved zygote;
- an ext4 /data disk (`data.img`), and `trigger nonencrypted` at late-fs: with
  /data mounted before init, nothing else starts the main and late_start
  classes (installd, ...), and without installd SettingsProvider has no data
  directory;
- the sensors HAL undeclared (it needs the emulator's pipe), so sensorservice
  runs without sensors instead of the framework waiting for it;
- `media` (mediaserver) stopped: it exits 127 at once and init restarted it
  without pause;
- `xt_quota2` in the kernel (patches/kernel/0006, from Android's common
  kernel): netd's global data alert;
- `ro.hw_timeout_multiplier=10` and more CPUs (`android-smp`): on one CPU the
  watchdog killed system_server.

The "There's an internal problem with your device" dialog (Android's VINTF
check, Build.isBuildConsistent) is gone: Android's init runs in its own UTS
namespace with release `5.4.250-unkernel` (kernel UTS_NS_OSRELEASE) and
reads a /proc/config.gz written at boot (PROC_CONFIG_GZ_WRITABLE) that
`android-kconfig.py` makes from the kernel's .config plus the 117 options the
level-5 matrix requires for 5.4.61. Both are deliberate overrides for that
check only; the rest of the system sees the real kernel.

Open:
Bluetooth's crash, input (taps/keys), GPU rendering in the browser (virgl),
precompiled framework code (about 4 minutes of every 1-CPU boot is bytecode
verification).

## Browser with GPU rendering (2026-12-01)

`pnpm run dev` serves the page. The built images live in `run/`
(`kernel.wasm`, `base.cpio`, `system.img`, `vendor.img`, the `/data`
template). The page boots in a worker (4 CPUs), with `gl` and `gpu`: Mesa
in Android renders through virgl on the browser's WebGL 2, the composer
scans out the client target as it is (patches/kernel/0007: virtio-gpu takes
ABGR/XBGR), and the canvas paints the scanout.

Wayland: with wland's relay in the vendor image (`WLANDR=wlandr` to
waydroid-vendor.sh; the static `--link` build, wlandr
0.1.0-261125-0023837, is `android/wlandr` in the volume), android-init.sh
starts it outside Android at /dev/wayland/wayland-0 and the composer logs
`opened (wayland)`: client targets go to wland on the page as
zwp_linux_dmabuf_v1 buffers (zero-copy virtio-gpu), with vsync from the
page's frames. `?wayland=0` on the page, or a vendor image without wlandr,
falls back to KMS.

## Persistence, Bluetooth and networking (2026-12-01)

- /data persists in the browser: the page's data disk keeps the guest's
  writes in OPFS (IndexedDB in a private window). A boot counter on /data
  read 2 on the second launch.
- Bluetooth: with the feature files emptied and `android.hardware.bluetooth`
  removed from handheld_core_hardware.xml, nothing starts the stack (no more
  `bt_hci_ != nullptr` aborts).
- Network: eth0 is unkernel's kwnet on the SDK's user-mode stack (DHCP gives
  10.0.2.15/24, gateway 10.0.2.2, DNS 10.0.2.3; TCP to the internet, no
  UDP beyond DNS, no IPv6). The vendor declares `android.hardware.ethernet`,
  so EthernetService runs Android's own DHCP client on eth0, which
  android-init.sh leaves unconfigured. The emulator's
  `goldfish_overlay_connectivity_gsi.apk` is removed: its
  `config_ethernet_interfaces` ("eth0;11,12,14;;") makes eth0 a restricted
  network no app request matches. NetworkMonitor validates it (DNS, HTTP and
  HTTPS generate_204). In Node TCP goes straight to host sockets; on the
  site it goes through the Wisp relay at `/wisp/` (`cloudflare/worker.js`).
  `android-net.sh` reports it.

## Waydroid base: LineageOS 20, redistributable (2026-12-01)

The Google images (the GSI's system.img and the emulator's vendor image)
may not be redistributed (Android SDK License 3.4; the GSI page: "You
shouldn't redistribute GSIs"), so the system is now Waydroid's: LineageOS 20
(Android 13), open source and published by Waydroid. Sizes after dropping
the unused 32-bit trees (`android-strip32.sh`): system.img 1,744 MiB
(515 MiB gzip), vendor.img 336 MiB (81 MiB gzip). Vanilla Waydroid was
1,903 MiB / 448 MiB.

```sh
# .build/android/: lineage-20.0-20260927-VANILLA-waydroid_arm64-system.zip
# and lineage-20.0-20261022-MAINLINE-waydroid_arm64-vendor.zip from
# sourceforge.net/projects/waydroid (images/system/lineage/waydroid_arm64,
# images/vendor/waydroid_arm64); system.img and waydroid-vendor.img unzipped
# into the volume's android/
cd /src/android
SYSTEM_IMG=system.img HWC=hwcomposer.unkernel.so /d/waydroid-vendor.sh waydroid-vendor.img vendor.img
/d/android-strip32.sh system.img vendor.img
truncate -s 4G data.img && mkfs.ext4 -q -L data -O ^metadata_csum data.img
# boot: --disk android/system.img:ro --disk android/vendor.img:ro
#   --disk android/data.img --append "... androidboot.hardware=waydroid ..."
```

What Waydroid's host tool normally does, done here instead:
- `android-chroot.sh` mounts binderfs and opens its nodes (0666): Waydroid's
  init.rc leaves binder to its host.
- `waydroid-vendor.sh` writes the props of Waydroid's waydroid.prop into
  build.prop (minigbm_gbm_mesa gralloc, Mesa EGL, `ro.vndk.lite`).

kwemu runs AArch64 only and Waydroid's images are 64/32-bit:
- `android-strip32.sh` deletes `/system/lib`, flattened APEX `lib/`,
  `/vendor/lib` (32-bit Mesa), `oat/arm`, and ELF32 binaries (app_process32,
  the 32-bit linker, drmserver, mediaserver, 32-bit HAL services);
- build.prop sets the ABI lists to arm64-v8a explicitly and `ro.zygote=zygote64`;
- android-init.sh binds a primary-only `init.zygote64_32.rc` (there is no
  init.zygote64.rc), an init.rc without the 32-bit BoringSSL self-tests
  (their failure reboots), and an init.waydroid.rc whose 32-bit audio HAL
  services run `true`;
- the vendor's 32-bit BoringSSL test is dropped, the 32-bit services
  (drmserver, mediaserver, CAS, OMX) are stopped at early-init;
- audio: its HAL is loaded in audioserver (passthrough, `arch="32+64"`) from
  the 64-bit implementations, with AOSP's stub primary module
  (`ro.hardware.audio.primary=default`, no sound); the VNDK libraries the
  implementations need (libfmq, libaudioutils, ...) are copied to
  /vendor/lib64 for audioserver's sphal namespace.

Declared HALs nothing serves here are removed from the manifest, since a
client's getService() waits for a declared HAL: Waydroid's own (display,
window, task, clipboard), camera, sensors, CAS, OMX. The composer is ours
(hwcomposer.unkernel) instead of Waydroid's (Wayland).

android-init.sh also binds a null node of its own over /proc/sysrq-trigger
in Android's namespace: init's fatal path (a critical service crashing in a
loop) ends with sysrq "c", which crashed the whole machine. Not /dev/null
itself: init.rc makes /proc/sysrq-trigger root:system 0220. `KMSG=1` keeps
kernel messages on the console.

Result in Node (4 CPUs, llvmpipe): first boot on a blank /data,
boot_completed and Launcher3 at about 11 minutes; no crash loops; ethernet
validated (ping, DNS, HTTP 204).

## Pre-booted /data (2026-12-01)

The page's data.img is booted once in Node and shut down cleanly
(`android-preboot.sh`), so a visitor's first boot skips Android's first-boot
work and starts from a set-up /data (163 MB used of 4 GB, 64 MB sparse):

```sh
cd /src/android && truncate -s 4G data-preboot.img && mkfs.ext4 -q -L data -O ^metadata_csum data-preboot.img
# boot as above with --disk android/data-preboot.img and
#   --input "/mnt/host/android-preboot.sh 1800 120; poweroff\n"
cp --sparse=always data-preboot.img .../web/data.img   # then: fallocate --dig-holes
```

Every visitor starts from the same /data: the same Android ID, keystore and
adb keys. Fine for a demo, not for a product. The page's IndexedDB overlay
key (`persist: "waydroid-data-preboot-1"`) names this image: a new data.img
needs a new key, since an overlay only fits the image it was written on.

In the browser (4 CPUs, virgl on WebGL 2): boot_completed and Launcher3 in about
2 minutes, ethernet validated. A first
boot on a blank /data did not reach the launcher in 20 minutes there.

## Boot time (2026-12-01)

`android-timeline.sh` (the page runs it with `?timeline=S`, S seconds after
boot, and logs the result) prints
when init's services started (ro.boottime.*) and Android's boot milestones,
in seconds since the kernel started. Pre-booted /data, 4 CPUs:

| milestone                 | Node (llvmpipe) | browser (virgl, returning) |
|---------------------------|-----------------|------------------------|
| zygote starts             | 5.3             | 4.4                    |
| zygote preload            | 7.7 - 12.9      | 7.4 - 11.9             |
| system_server runs        | 14.4            | 13.3                   |
| activity manager ready    | 19.9            | 18.7                   |
| screen enabled            | 24.3            | 21.1                   |
| boot animation done       | 29.3            | 26.0                   |
| launcher resumed          | 42.1            | 29.7                   |

Fixed: vold tears down every mount under /mnt at start; the old root
pivot_root left at /mnt/.oldroot is busy, so it retried for 20 s while init
waited on `vdc checkpoint markBootAttempt`. The old root now goes under
/debug_ramdisk, which init detaches itself (launcher 65 s -> 42 s in Node).

A boot reads about 700 MB from the disks (the page's `blk=` stat).

## Installing APKs (2026-12-01)

Drop .apk files on the page (or use its "Install APK…" button): each is
copied into Android's /data/local/tmp in 8 MB pieces and installed with
`cmd package install -r -g` (`android-install.sh`); the result shows on the
screen. `-g` grants the APK every runtime permission it declares, with no
prompt, so a dropped APK starts with all of them. Only APKs with arm64-v8a native code (or none) install: kwemu runs
64-bit ARM only. The app passes file drops to the page
(`disable_drag_drop_handler`). Test hook, on a dev server started with
`UNDROID_TEST_HOOKS=1`, for APKs that server serves: `installapk=URL@S`
(F-Droid, 12 MB: copied and installed in about 1.3 s).

## /data in OPFS (2026-12-01)

/data is the SDK's persistent data disk (`kind: "data"`), kept in the
visitor's browser: in OPFS (the browser's file storage for sites; faster
than IndexedDB for Android's many writes) where it is allowed, else in
IndexedDB (a private window). A first visit fills it from the template, the
pre-booted /data as a gzipped kwsparse image (3.3 MiB for 64 MiB of
blocks); later visits find the saved disk (`dataDiskInfo`) and skip the
download. data.img is no longer served.

```sh
node scripts/make-data-template.mjs data-preboot.img run/data-preboot-10.kwsparse.gz
```

A new template needs a new `DATA.version` in `web/android.js` and a new file name in `web/files.js`.
A visitor whose saved disk has a version in `DATA.earlier` keeps that disk
as /data, and Android updates it on boot as after a system update, without
what the new template adds. Other visitors start from the new template.
One tab at a time
owns /data (a Web Lock); a second tab says so instead of booting. Test
option: `data=idb` forces IndexedDB.

Tested in headless Chrome over the DevTools protocol (fresh profile): OPFS
disk created from the template in about 1 s, Android's window at 30 s;
the same profile's second boot reused the saved disk (boot number 2, no
template download); IndexedDB fallback; a second tab refused.

## Android 16: redroid and microG (2026-12-02)

The system here is redroid 16 (`redroid/redroid:16.0.0_64only-latest`,
pinned by digest) with microG 0.3.18.252432 (GmsCore and Companion) and
Aurora Store 4.8.5 as privileged product apps, and services.jar patched so
the package manager reports Google's certificate for microG's apps while
they carry microG's own (and so boot does not wait for the keyguard, see
"Boot time" below).

```sh
docker/redroid16-images.sh      # android/redroid16: rootfs, sys-stage, system.img, vendor.img, data.img
docker/microg/fetch.sh          # apktool, the microG APKs and Aurora Store into .build/dl, SHA-256 pinned
docker build -t undroid-microg-tools -f docker/microg-tools.Dockerfile docker
docker run --rm -v unkernel-work:/src -v "$PWD/.build/dl:/dl:ro" -v "$PWD/docker/microg:/m:ro" \
  undroid-microg-tools sh /m/build.sh      # android/redroid16/system-microg.img
kernel/build.sh android-smp     # with patches/kernel/0001-0016
node js/cli.ts --kernel vendor/build/kernel-android-smp/vmlinux32.wasm --cpus 4 \
  --distro .../alpine.erofs --disk android/redroid16/system-microg.img:ro \
  --disk android/redroid16/vendor.img:ro --disk android/redroid16/data.img \
  --append "printk.devkmsg=on log_buf_len=16M selinux_permissive" ...
```

What Android 16 needed on top of the Android 13 setup:
- libcutils and gralloc use memfd only when `ASHMEM_GET_SIZE` works on it:
  the memfd ashmem ioctl shim from Android's kernel (patches/kernel/0012-0013);
- NetBpfLoad refuses programs the kernel did not JIT, and WASM has no BPF
  JIT: interpreted programs report their bytecode as the JIT image
  (0014-0015), on full eBPF (0011);
- cgroups.json mounts the v1 cpuset controller: `CPUSETS_V1` in
  kw_android_smp.config (0016; cpusets need SMP);
- redroid sets `ro.cold_boot_done`, so ueventd never fills /dev:
  android-chroot.sh gives it devtmpfs, shared with Alpine, so android-init.sh
  drops redroid's `rm -rf /dev/input`;
- the slow-hardware props in vendor/build.prop (`ro.hw_timeout_multiplier=10`
  and the rest), as for Android 13;
- /proc/sysrq-trigger on a null node of its own (see above): on the shared
  devtmpfs, init.rc's chmod made /dev/null unreadable, and system_server's
  fd-leak check then aborted it every 143 s.

Result in Node (4 CPUs, no GPU): sys.boot_completed in under a minute on a
set-up /data, system_server stable, GmsCore and its network and fused
location providers running. getPackageInfo returns Google's certificate in
both `signatures` and `signingInfo` for com.google.android.gms and
com.android.vending, and their own certificates for other apps.

### The screen, touch and the browser

```sh
# vendor.img carries redroid-scanout (redroid-scanout.c, built by redroid16-images.sh)
# boot as above with --gpu --display=540x960, kwinput.touch=1 in --append,
# and {fb=FILE} in --input to save the screen
# the page's /data template: a blank disk booted once in Node (no --gpu)
cd /src/android/redroid16 && truncate -s 4G data-preboot.img && mkfs.ext4 -q -L data -O ^metadata_csum data-preboot.img
#   boot with --disk android/redroid16/data-preboot.img and
#   --input "/mnt/host/android-preboot.sh 1800 120; poweroff\n"
# on the host, from the repo root (the container reads the volume, writes run/)
docker run --rm -v unkernel-work:/src -v "$PWD:/repo" -w /repo undroid-kernel-build \
  node scripts/make-data-template.mjs /src/android/redroid16/data-preboot.img run/data-redroid16-preboot-3.kwsparse.gz
# run/: kernel.wasm (kernel-android-smp), base.cpio, system.img
# (system-microg.img), vendor.img and that template; then
pnpm run dev
```

Make the template only from a pre-boot whose last line is `preboot: OK`.
When Android does not boot or shut down, /data stays mounted, or microG's
settings or "appear on top" app-op are not written, android-preboot.sh
ends with `preboot: FAILED:` and the reason, and exits 1.

redroid16-images.sh refuses to overwrite an existing tree. A tree made
before redroid-scanout needs, in /src/android/redroid16: `mkdir -m 0755
sys-stage/ipc`, the zig cc line from redroid16-images.sh, system.img and
vendor.img again with its mke2fs lines plus `-F`, then microg/build.sh for
system-microg.img.

- redroid's composer (hwcomposer.redroid.so, HWC1) has no display of its
  own. With `ro.boot.use_redroid_stream=1` it listens on
  /ipc/hwcomposer.sock. While a client is connected it composes every layer
  with GLES, and for each frame it sends the client target's gralloc handle
  (64 bytes), then one byte that carries the buffer's fd, and waits for a
  reply. redroid's own client is a VNC server. `redroid-scanout` implements
  the same protocol, read from the disassembly of the composer and of
  vncserver. It runs in Alpine, holds DRM master on card0 and shows each
  frame with KMS.
- `redroid-scanout` exits 0 once it holds master and keeps serving in the
  background, and only then does android-init.sh turn the stream on. A
  scanout left from an earlier run of android-init.sh counts as ready,
  because it keeps master and reconnects to the new composer. It refuses a
  socket whose peer is an app (uid 10000 and up). Android's size is card0's
  mode (`--display`), since the buffer is shown unscaled and the
  touchscreen spans the display; `REDROID_WIDTH` and `REDROID_HEIGHT` apply
  only without the display.
- Host GPU mode (Mesa on card0 through gralloc.gbm) needs virgl, because
  redroid's Mesa 24.0.8 has hardware drivers only (no kms_swrast or swrast).
  In the browser the WebGL 2 virgl is there, and the client target's
  dma-buf is scanned out as it is. It is never copied: virgl renders on the
  host, so its pages in the guest are stale. Node has no 3D, so
  android-init.sh asks `redroid-scanout --has-3d` and falls back to guest
  mode: ANGLE on SwiftShader's Vulkan (vulkan.pastel.so), with AOSP's ashmem
  gralloc. Those frames are copied into a dumb buffer with R and B swapped,
  since virtio-gpu always makes dumb buffers XRGB8888.
- redroid creates /ipc on Docker's writable root. Here the root is
  read-only, so the system image has an empty /ipc and android-init.sh
  mounts a tmpfs on it that belongs to the composer (system:graphics, 0775),
  so no app can create hwcomposer.sock first. init's `mkdir /ipc 0777`
  would chmod it, so android-init.sh makes that `mkdir /ipc 0775 system
  graphics`.
- uinputd (VNC's touch input) needs /dev/uinput, which this kernel does not
  have, and each of its restarts restarts zygote, so android-init.sh drops
  its start. Touch comes from kwinput (`kwinput.touch=1`).
- Without a coldboot, ueventd never applies its `/dev/input/* 0660 root
  input` rule, so android-init.sh sets it on the evdev nodes. EventHub then
  finds the kwinput touchscreen, mouse and keyboard.
- The page boots with `selinux_permissive kwinput.touch=1` (no
  `androidboot.hardware`: android-init.sh passes redroid's to init) and a
  new /data name and version (`redroid16-data`, now `preboot-3`). Its
  on-demand WebView helper, written for Android 13, starts only when
  `android-webview.sh status` exits 0 and prints `idle` or `request`. On
  redroid 16 it prints `ready`, because the system image has
  /product/app/webview/webview.apk.

Result: in Chrome (4 CPUs, 1024 MB, WebGL 2 on ANGLE Metal, an M2 Pro),
sys.boot_completed 58 s after the page started on a first visit, from the
pre-booted /data, and 49 s after a reload (earlier runs: 76 s and 44 s).
The home screen shows, and a click on the canvas opens microG Settings,
whose Self-Check passes signature spoofing and both microG signatures. In
Node (guest mode) the home screen is up about 180 s after the kernel
starts.

Open: Android 13 has not been booted on the SMP kernel since it gained cpuset v1.
Running android-init.sh again after killing
Android's init turns the stream back on, but Android does not come back:
ART aborts in `GetDefaultBootImageLocation`.

### Boot time (2026-12-03)

When the screen turns on, the window manager waits for the keyguard to
draw, and before boot completes that wait is 5 s
(`getKeyguardDrawnTimeout()`). `sys.boot_completed` waits for the screen.
SystemUI's keyguard service connects only after boot here (in Node, 9 s
after `boot_progress_enable_screen`), so a boot waited twice for a keyguard
that could not answer: the display powering on, then `enable_screen`. Both
logged `onScreenTurningOn(): no keyguard service!` and timed out 5 s later.
From `enable_screen` to `sf_stop_bootanim` took 5.0 to 5.7 s in Node and
5.07 s in Chrome (37.16 to 42.23 s).

microg/build.sh (keyguard.py) makes that pre-boot timeout 0 while the
keyguard service is not bound and no secure lock screen (PIN, pattern or
password) is set. A bound keyguard or a secure lock screen still gets the
5 s, and after boot the timeout is the stock one. FallbackHome, shown until
the user is unlocked, has nothing on it. In five Node boots with the patch,
that gap was 0.05 to 3.5 s, against 5.05 to 5.74 s in five without it,
booted in turn. Those runs used earlier versions of the patch: the first
skipped the wait even for a bound keyguard, and the second did not check
the lock screen. Neither makes a difference while the keyguard is unbound
and no PIN is set. With the final version the gap was 0.08 and 3.95 s,
and 1.80 s in Chrome (the built site, a saved /data, boot_completed 38.3 s
after the page started, at a load average of 14).
After setting a PIN, the next boot waited 5 s twice, as stock does, and the
gap was 5.04 s. sys.boot_completed itself moved by -7.2, -10.3, -2.5, +8.9
and +22.9 s in the five pairs: the first on an idle host, the rest with a load
average of 6 to 19 from other programs. The system image changed, so /data
was pre-booted again (`preboot-2`).

The page used to ask for boot_completed every 10 s, so it saw the end of
the boot 5 s late on average. Its probe now checks every second in the
guest for 15 s per call. One getprop through nsenter costs about 73 ms.

The /data template is 28.1 MiB, and Cloudflare serves files of at most
25 MiB, so `pnpm run build` writes it as 16 MiB parts with a manifest
(TEMPLATE.json), and the hosted page joins them. `pnpm run dev` still
serves the single file from run/.

The page now gives the guest 2048 MB by default (`mem=1024` still works).
With 2048 MB a Node boot reached boot_completed in 40.7 s against 42.1 s
with 1024 MB, with a third of the major faults (5.7k against 15 to 19k).
The difference may be larger in the browser, where a fault fetches a
block over HTTP.

Tried and left out, measured in Node with alternating boots:
- compiling the apps (speed-profile, from the profiles of the pre-boot)
  into /data: SystemUI, Launcher3 and Settings ship verify-only odex files,
  but boot_completed did not move (-3.4, +1.5 and +1.5 s in three pairs).
  It adds 17 MB to /data, and 146 MB more with GmsCore, which ART compiles
  in full because other apps load it;
- 8 vCPUs instead of 4: 47.5 s against 47.0 s;
- Bluetooth off: once booted the guest is 0.5% busy (115 of 24,000 jiffies a
  minute), 90 jiffies with Bluetooth off.

Single boots vary by 20 s or more when the host is busy, so the numbers in
this list come from runs on an idle host, one boot at a time.

### unkernel b033dc7 (2026-12-03)

unkernel is now pinned at b033dc7 (npm 0.3.0-261202-b033dc7) instead of
3ef745b. That version reworks kwemu's JIT (block chaining, exact code marks,
fused multiply-add; upstream #135) and speeds up its floating-point and
vector code (#151). patches/unkernel and the 16 kernel patches apply
unchanged. Upstream's kernel series has one more patch, which limits FUSE
readdir replies to one page with a flat vmalloc. The page boots the Alpine
image published with that version.

Boot time barely moved. In Node (4 CPUs, 2048 MB, no network, the pre-booted
/data, four pairs of alternating boots on a quiet host), boot_completed came
35.7 s after the kernel started, against 36.2 s on 3ef745b, inside the 2 s
spread of either. system_run to ams_ready took 14.7 s against 15.6 s. The
JIT changes were measured on hot loops, and a boot runs mostly cold code.

### Network on redroid 16 (2026-12-03)

redroid sets up eth0 differently from the Waydroid base above. At boot its
`ipconfigstore` writes `/data/misc/ethernet/ipconfig.txt` as a STATIC
configuration: eth0's current address, the gateway from `/proc/net/route`, and
DNS from `ro.boot.redroid_net_dns1` (8.8.8.8 when unset). `android-init.sh`
flushed eth0's address so that Android's DHCP client would configure it, which
left redroid's static configuration with no address. NetworkStack's IpClient
then crashed on a null `LinkAddress`, system_server died with "Lost network
stack", and Android never finished booting whenever a network was attached. The
page attached no network on localhost, which hid the crash there.

eth0 now keeps 10.0.2.15/24, and init gets `androidboot.redroid_net_ndns=1
androidboot.redroid_net_dns1=10.0.2.3`, the SDK's DNS server, because 8.8.8.8
over UDP cannot go through a Wisp relay. The local servers (`pnpm run dev` and
`scripts/serve-site.mjs`) now relay too, in `scripts/wisp-node.mjs`, with the
Worker's session code (`cloudflare/wisp.js`). In Chrome through the dev server,
boot_completed came 41.6 s after the page opened, the network was VALIDATED, and
`android-net.sh` got `HTTP/1.0 204` from connectivitycheck.gstatic.com. NTP
still fails, because it uses UDP.

### Aurora Store (2026-12-03)

Aurora Store 4.8.5 is a privileged product app in
`/product/priv-app/AuroraStore`. It is Aurora's preload build, which differs
from the regular one by asking for INSTALL_PACKAGES and DELETE_PACKAGES.
fetch.sh pins the APK from Aurora's GitLab release, and build.sh checks that
its certificate is the one whose SHA-256 Aurora's README lists. privperms.py
allows the two privileged permissions (`privapp-permissions-aurora.xml`).
Aurora's one native library (androidx.graphics.path) is copied to
`lib/arm64`, as GmsCore's are.

The package manager scans the system image on every boot, so a /data saved
before Aurora picks it up at its next boot. In Node, on the `preboot-2`
pre-booted /data, it was installed with both permissions granted by
boot_completed (65 s). Nothing in it is compiled ahead of time, and its first
start took 19.6 and 23.1 s in two boots (`am start -W`, cold). The home
screen shows no icon for it.

Aurora does not install anything until "Install unknown apps" is allowed for
it: it checks `canRequestPackageInstalls()`, which reads that app-op, not
INSTALL_PACKAGES. The default-permissions files cover runtime permissions
only, so `aurora.rc` runs `aurora-install-sources.sh` once boot completes. It
sets the app-op to allow while it is still at its default, so a user who
turns it off in Settings keeps it off. In Node, on a copy of the pre-booted
/data, the service ran right after boot_completed and Aurora's setup screen
showed the installer permission as granted. Set to deny and given 40 s to
save it, the app-op was still deny after a reboot. With the switch on and an
anonymous login, Google Authenticator installed from Aurora in about 20 s
with no confirmation dialog, and the package manager recorded
com.aurora.store as its installer. `default-permissions-aurora.xml` grants
POST_NOTIFICATIONS, but Android applies those defaults only on a first boot
or after the build fingerprint changes, so the grant first applies on
`preboot-3`, the first /data pre-booted with Aurora in the system image.

### microG defaults and GsfProxy (2026-12-03)

On `preboot-2`, microG's Self-Check flagged two things: microG Services
Framework was not installed, and GmsCore lacked five permissions (read and
write shared storage, GET_ACCOUNTS, RECEIVE_SMS and "appear on top").
Device registration, Cloud Messaging and every Play Store services switch
were off, so no app got push messages until the user turned them on in
microG Settings.

- GsfProxy 0.1.0 (`com.google.android.gsf`, microG's last release, from
  2016) is a product app in `/product/app/GsfProxy`. fetch.sh pins it, and
  build.sh checks that microG's certificate signs it. Its one service hands
  old C2DM apps' registrations to GmsCore. It targets SDK 23. Android 16
  does not install an app that targets less than 24, but it scans the apps
  on the product partition at boot instead of installing them, and
  Self-Check finds GsfProxy.
- default-permissions-microg.xml grants GmsCore GET_ACCOUNTS,
  READ_EXTERNAL_STORAGE, WRITE_EXTERNAL_STORAGE and RECEIVE_SMS, and
  Companion ACCESS_COARSE_LOCATION. Android applies these on a first boot
  only, so /data was pre-booted again.
- "Appear on top" is an app-op, so android-preboot.sh sets it before the
  shutdown. Android 16 keeps app-op modes in the permission module's
  `access.abx` (`/data/misc_de/0/apexdata/com.android.permission/`) and
  saves it a few seconds after a change. The first pre-boot shut down
  before that save, and the next boot had the mode at its default. The
  script now waits until the file is newer than the change (2 s).
- Once Android has shut down, android-preboot.sh turns these on in
  GmsCore's `com.google.android.gms_preferences.xml`: device registration
  (`checkin_enable_service`), Cloud Messaging (`gcm_enable_mcs_service`),
  license verification (`vending_licensing`), on-demand components
  (`vending_split_install`) and asset delivery (`vending_asset_delivery`).
  The keys come from flipping each switch in microG Settings and comparing
  the file. Writing them while Android runs does not work: a running
  GmsCore writes its cached preferences back, and a check-in during the
  pre-boot would give every visitor the same Android ID and push token.
  Billing (`vending_billing`), which microG calls experimental and warns
  "may lead to loss of money", stays off, as do "Automatically add free apps
  to library", which adds apps to the user's Google account, and "device
  information sync".
- The same edit removes `device_profile_serial`. `preboot-2` carried one
  (`008741A7D7D1E7E3`), so every visitor who turned on registration would
  have checked in with the same serial. GmsCore makes a new one when it is
  missing. For the same reason `preboot-2` is not in `DATA.earlier`: a
  visitor's `preboot-2` disk is not kept, and the phone starts over from
  `preboot-3`.

The /data template is now `preboot-3`, 34.4 MiB gzipped (28.1 MiB before;
Aurora is pre-booted in it too). In Node with the network, on copies of it,
Self-Check passed every item, GmsCore checked in on its own after boot
(`Checked in as 3167b7e2ad47de0c`), and Cloud Messaging logged in to
mtalk.google.com:5228. Boots from three pre-boots made different serials
(`008741A5A5B3C6C4`, `008741C3A5F2E4C4`, `008741D5A1E2E4B7`). Not tested
yet: check-in and push through the browser's Wisp relay, and signing in
with a Google account.
