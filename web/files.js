// SPDX-License-Identifier: MIT
// The files the page needs, named once. The page imports it, and so do
// scripts/serve.mjs, scripts/fetch-alpine.mjs, scripts/build-site.mjs and the
// page tests, so no file reads another's source to find a name.

/** The built files the page boots, in run/ (and served from the page's root). */
export const IMAGES = /** @type {const} */ (["kernel.wasm", "base.cpio", "system.img", "vendor.img"]);

/** The pre-booted /data, in run/. A new one needs a new `version` in android.js. */
export const DATA_TEMPLATE = "data-redroid16-preboot-3.kwsparse.gz";

/** Alpine, the userland that starts Android's init: the file name in distros/. */
export const DISTRO_FILE = "alpine.erofs";

/** The guest scripts the page copies into Alpine, from docker/. */
export const SCRIPTS = [
	"android-chroot.sh", "android-ns.sh", "android-init.sh", "android-kernel-config.gz",
	"android-net.sh", "android-timeline.sh", "android-install.sh", "android-webview.sh", "install-webview.apk.gz",
];

/** Everything the build and the dev server read from run/. */
export const RUN_FILES = [...IMAGES, DATA_TEMPLATE];
