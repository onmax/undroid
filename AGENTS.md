# AGENTS.md

Undroid runs Android 16 (redroid, with microG) in a browser tab on unkernel, a Linux kernel compiled to WebAssembly.
The page boots Alpine, copies the guest scripts into it, and those start Android's own init.

## Map

- `web/`: the page. `android.js` runs the boot; `boot.js`, `input.js`, `screen.js` and `storage.js` take their browser objects as arguments so Node tests drive them; `files.js` names the files; `sw.js` serves the disk images from pieces.
- `cloudflare/worker.js`: the hosted Worker (the page and the relay at /wisp/). `cloudflare/wisp.js` is the one Wisp implementation; `scripts/wisp-node.mjs` runs it on Node for the dev server.
- `scripts/`: `serve.mjs` (dev server), `build-site.mjs` and `pieces.mjs` (the static site), `images.mjs` (pinned images), `fetch-alpine.mjs`, `make-data-template.mjs`, `lint-sh.mjs`.
- `docker/`: the guest scripts, busybox ash, which the page copies into Alpine's /mnt/host; `redroid-scanout.c`; the image builds (`redroid16-images.sh`, `docker/microg/`). `docker/README.md` explains every build.
- `patches/kernel/` and `patches/unkernel/`: the kernel and unkernel patches.
- `test/unit/` (node --test) and `test/e2e/` (Playwright).

## Commands

Node 24.2 or newer (`engines` in `package.json`), and the pnpm version `packageManager` pins.

```sh
pnpm install
pnpm run lint        # eslint, and shellcheck (local, else in Docker) on docker/ and scripts/
pnpm run typecheck   # wrangler types, then tsc on each tsconfig
pnpm test            # unit tests; busybox runs the guest-script tests, python3 the microG ones, else they skip
pnpm exec playwright install chromium                    # once
pnpm exec playwright test --grep-invert "boots Android"  # page tests, no images needed
pnpm exec playwright test                                # also the two boot tests
pnpm run dev         # http://127.0.0.1:8788/
```

A boot needs `run/` (`kernel.wasm`, `base.cpio`, `system.img`, `vendor.img` and the /data template) and `distros/alpine.erofs`: run `pnpm run fetch-alpine` and `pnpm run fetch-images`.
Without `run/` the boot tests skip. One boot reaches boot_completed in about 2.5 to 3.5 minutes; each test allows 10. Playwright starts its own server on port 8790.

## Invariants

Each line ends with its guard: the test that fails when the rule breaks, "boot only" when only a real boot shows it, or "none".

- Name each file the page, the server and the build need once, in `web/files.js`, and import it: a second spelling drifts. Guard: `test/unit/files.test.mjs` "the page takes the file names from files.js and spells none of them again".
- No script reads `web/android.js` as text; import `web/files.js` instead, since a pattern over the page's source breaks when it changes. Guard: `test/unit/files.test.mjs` "no script reads web/android.js as text".
- A guest script that looks into Android sources /mnt/host/android-ns.sh for `IPID` and `CH`, and never pastes its lines: one copy finds init and enters its namespaces. Guard: `test/unit/guest-scripts.test.mjs` "guest scripts source android-ns.sh instead of pasting its lines" and `test/unit/guest-scripts.test.mjs` "android-ns.sh finds Android's second-stage init".
- `android-init.sh` exits 1 when init is missing or has exited, and its last line is `android-init.sh: <why>`: the page shows that line as the reason. Guard: `test/unit/boot.test.mjs` "when android-init.sh ends, the page gets its last line" and `test/unit/guest-scripts.test.mjs` "android-init.sh ends with one line for the page when Android's init is missing".
- The page copies all guest scripts as one tar archive in one exec, and a missing script stops the boot: each exec is a round trip into the guest. Guard: `test/unit/boot.test.mjs` "all the scripts go into /mnt/host with one exec" and `test/unit/boot.test.mjs` "a script the server does not have stops the boot, naming it".
- adbd stays a stub (`stub_adbd`, not updatable, so init also refuses the adbd APEX's definition): the build is debuggable. Guard: `test/unit/guest-scripts.test.mjs` "android-init.sh stub_adbd replaces adbd's service and keeps the rest" and `test/unit/guest-scripts.test.mjs` "android-init.sh stub_adbd fails on".
- Android's init starts with a clean environment (`env -i` before `unshare`, then `OLDPWD`, `PWD` and `SHLVL` unset): Alpine's variables would reach every Android service. Guard: boot only.
- `web/sw.js` keeps pieces in the cache `img-pieces-v2` under each image's version, refuses a piece of the wrong length, and drops other versions and older caches: a bad piece would stay until the next image. Guard: `test/unit/sw.test.mjs` "refuses a piece that arrives short and does not keep it" and `test/unit/sw.test.mjs` "drops cached pieces of the image's other versions only" and `test/unit/sw.test.mjs` "on activate, deletes old piece caches and keeps others".
- `web/sw.js` answers an open-ended Range, or no Range on an image over 64 pieces, with a 206 of at most 16 pieces; it parses only `bytes=N-` and `bytes=N-M`; the ETag is the image version, which the SDK compares on each read: no request pulls a whole large image. Guard: `test/unit/sw.test.mjs` "bounds an open-ended Range to 16 pieces" and `test/unit/sw.test.mjs` "answers a small image without Range whole, as 200".
- Keys go to Android only while the screen has focus, a tap gives it focus, and keys held at blur are released: Tab, Enter and F5 on a page button stay the page's. Guard: `test/unit/input.test.mjs` "keys on a page button stay the page's" and `test/unit/input.test.mjs` "a tap on the screen gives it focus, and Escape then works" and `test/unit/input.test.mjs` "keys held when the window loses focus are released".
- Escape is Android's Back (158): Android draws its own navigation bar. Guard: `test/unit/input.test.mjs` "Escape is Android's Back".
- The wheel adds up deltas, sends whole 100 px notches and keeps the rest: a trackpad sends many small deltas. Guard: `test/unit/input.test.mjs` "wheel: a notch is 100 px" and `test/unit/input.test.mjs` "wheel: a trackpad flick is a few notches".
- One pointer is the finger, the others wait until it lifts, and only the primary mouse button touches: the touchscreen has one contact. Guard: `test/unit/input.test.mjs` "a second finger is ignored" and `test/unit/input.test.mjs` "only the primary mouse button touches".
- The relay's address rules live once, in `blockedHost` and the mail ports of `cloudflare/wisp.js`, which the Worker and Node share; the Node adapter also checks DNS results: both relays must refuse the same hosts. Guard: `test/unit/worker.test.mjs` "session: blocks private, loopback, link-local and internal hosts, and mail ports" and `test/unit/wisp-node.test.mjs` "nodeConnect: refuses blocked addresses, also when DNS returns one".
- Static files are served before the Worker runs (`run_worker_first` lists only / and /index.html in wrangler.jsonc): the Worker is for the page and the relay. Guard: none.
- Image pieces sit under a version taken from the image's SHA-256 and are served `immutable`; all-zero pieces are listed in the manifest, not stored; `images.json` pins every `run/` file by SHA-256: a version never changes its bytes. Guard: `test/unit/pieces.test.mjs` "writePieces skips all-zero pieces" and `test/unit/images.test.mjs` "fetchImages rejects a download that does not match its pin".
- `lockData()` holds a Web Lock per /data version with a promise that never settles, and runs before `dataDisk()`: one tab owns /data for the page's life. Guard: none.
- `DATA.earlier` stays empty: no earlier template's disk is kept, for the reason docker/README.md gives. Guard: none.
- The render-blocking module script in `web/index.html` sizes the screen box before first paint: the box does not jump. Guard: `test/e2e/boot.spec.mjs` "the screen box has the chosen ratio before the page's script loads".
- On a first hosted visit the page waits up to 4 s for the service worker to take it over, then reloads: the disk images are read only through it. Guard: none.
- The old root goes under /debug_ramdisk, not /mnt: init detaches it, and vold unmounts all of /mnt. Guard: boot only.
- /proc/sysrq-trigger is bound to its own null node, /tmp/sysrq-null, not /dev/null: init's fatal path writes sysrq "c", and init.rc changes that node's mode. Guard: boot only.
- init shares Alpine's network namespace, so eth0 keeps 10.0.2.15, and DNS is 10.0.2.3, the SDK's: without an address NetworkStack crashes. Guard: boot only.
- `android-preboot.sh` writes microG's prefs after shutdown, in place with `cat >`: the file keeps its owner and mode, and a running GmsCore would write its cache back. Guard: none.
- `redroid-scanout.c` keeps the ashmem stride rule, the R/B swap on copy, no copy of a dma-buf, `drop_fb(keep_handle)`, the fork after `SET_MASTER` and the peer uid check: each is how Android's frames reach the page. Guard: boot only.
- MicrogSpoof reports Google's certificate only while the app carries microG's own: other apps see their real signer. Guard: none.
- `hook.py` and `keyguard.py` abort when their pattern is missing or already patched, and `keyguard.py` unless it matches once: a changed services.jar fails the build instead of booting wrong. Guard: `test/unit/microg.test.mjs` "hook.py aborts on a method with no return, and on a second run" and `test/unit/microg.test.mjs` "keyguard.py aborts and leaves the file alone with".
- Keep `patches/kernel/0004` (`selinux_permissive`) and `patches/kernel/0014` (interpreted BPF reported as JIT): Android 16 needs both, as docker/README.md says. Guard: boot only.
- `fetch.sh` checks a SHA-256 per download and `redroid16-images.sh` pins redroid by digest: change a pin only with the file it pins. Guard: none.
- Every repository path the READMEs and this file name in backticks exists, and `docker/README.md` describes every kernel patch. Guard: `test/unit/docs.test.mjs` "every repository path the READMEs name in backticks exists" and `test/unit/docs.test.mjs` "every patch in patches/kernel is described in docker/README.md".

## Changing things

- A new guest script goes in `docker/` with `#!/bin/sh` and an SPDX line, and its name in `SCRIPTS` in `web/files.js`: the dev server serves docker/ at /scripts/, and the build copies what `SCRIPTS` lists.
- A new /data template (`make-data-template.mjs`, see docker/README.md) gets a new file name in `DATA_TEMPLATE` in `web/files.js` and a new `DATA.version` in `web/android.js`. Put the old version in `DATA.earlier` only if visitors' saved disks of it should be kept. Then `pnpm run publish-images` and commit `images.json`.
- Before a commit, run lint, typecheck, the unit tests and the page tests. Boot once after a change to `docker/` or the boot path.
- Commit messages are `type(scope): summary`, lowercase after the colon, as in `fix(web): …` or `docs(docker): …`.
- When a change contradicts this file or a README, fix that line in the same commit.
