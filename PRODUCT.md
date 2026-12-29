# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Two audiences, visitors first (confirmed 2026-12-03):

- Curious visitors who arrive from a link or a post and want to watch a real Android boot in a browser tab, then try it.
- Developers who drop in APKs to test them without an emulator or a device.

The first impression serves the visitor. App install and the machine settings stay within reach for the developer without crowding it.

## Product Purpose

Undroid 16 runs Android 16 in a browser tab: redroid 16, with microG in place of Google Play services, on a Linux kernel compiled to WebAssembly (unkernel). The kernel, Android and its display run in the tab; nothing is streamed from a server. The phone a visitor sets up, with its apps and data, is stored in their browser and comes back on the next visit.

## Positioning

The whole phone runs on the visitor's own machine, inside the tab: no cloud VM, no video stream, nothing to install. Its storage is the browser's own (OPFS, or IndexedDB in a private window).

## Operating Context

- Desktop browsers first. Tested in Chrome. The page needs WebGL 2 and cross-origin isolation, which the server sets.
- Booting takes time: boot_completed came 41.6 s after the page opened in Chrome through the dev server (2026-12-03). The page shows progress until Android reports boot completed.
- Input: click and drag on the screen is touch, the keyboard types into Android, Esc is Back. Browser shortcuts (DevTools) stay with the browser.
- App install: drop an .apk, .apkm, .xapk or .apks on the screen, or pick one. Only 64-bit ARM (arm64-v8a) builds run.
- Machine choices on the page, kept for the next visit: 2 or 4 CPUs, 1024 or 2048 MB of memory (1024 by default on a device with 4 GB or less, else 2048), internet on or off, the screen (generic 360x640, 360x800 or 411x914 dp, or a named phone: Pixel 11, 11 Pro, 11 Pro XL, 10, 10a; Galaxy S26, S26+, S26 Ultra, A57, A37, A17; Redmi Note 15 5G, OnePlus 15, moto g57) and its pixels (scaled or exact). Storage use is shown.
- Deployed as a static site with a Cloudflare Worker that relays Android's network (Wisp). The local dev server relays too.

## Capabilities and Constraints

- Android 16, 64-bit only: 32-bit APKs do not run. No Google Play Store; microG stands in for Play services.
- Internet goes through a Wisp relay: TCP only, no UDP. Private and loopback addresses and mail ports are refused.
- One running phone per browser: a second tab shows "Already open in another tab".
- The screen is portrait: 540x960 at 240 dpi by default (360x640 dp). Generic dp sizes and named phones (each at its default resolution and Android density as shipped; some densities are estimates, marked on the page) can be picked, scaled to 540 px wide or at the phone's real pixels and density, which renders slower; any portrait size by URL (`screen=WxH@DPI`). Android draws its own navigation bar.
- Disk images are read on demand with Range requests; the first visit fills /data from a 28 MiB template.
- Error states the page must keep: browser without cross-origin isolation, no WebGL 2, images not built (local), already open in another tab.

## Brand Commitments

- Name: Undroid 16 ("Undroid" in short). Icons: `web/icon.svg`, `web/favicon.svg`, `web/icon-192.png`, `web/icon-512.png`, `web/apple-touch-icon.png`.
- Colours (pinned by the user, 2026-12-03): Deep Navy #040724 for text and dark surfaces, white, and gold #FFB700 for the logo and one highlight per layout, never for text on white. The other navy steps are tints of Deep Navy.
- Credits that stay on the page: the author, @Albermonte1 (x.com/Albermonte1), and the source repo (github.com/Albermonte/undroid); unkernel by @_pi0_ (unkernel.dev), Undroid by @KamilPyc (this project began as a copy of it), redroid, microG.
- Legal notice that stays: "Android is a trademark of Google LLC. redroid and microG are independent open-source projects; Undroid is not affiliated with Google, redroid or microG." and "Phone names are trademarks of their owners and only name screen sizes."

## Evidence on Hand

- The running phone is the demonstration.
- Boot-time measurements in `docker/README.md`.
- Social image `web/og.png`.
- No testimonials, user counts, press coverage or comparisons with other products exist. Do not invent them.

## Product Principles

1. The phone is the product: it leads, and everything else stays out of its way.
2. Honest about cost: show what is loading and how long it takes, and never fake readiness.
3. Local and private: say plainly that it runs and stores everything in this browser.
4. Visitors first, developers within reach: install and machine settings are one step away, not in the first impression.
