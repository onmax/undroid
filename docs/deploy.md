# Deploy

`pnpm run build` writes the static site to `.build/site`. The disk images become 512 KiB pieces that the page's service worker reads, and the `/data` template becomes 16 MiB parts that the page joins, since Cloudflare serves files of at most 25 MiB. `pnpm run deploy` publishes the site with the Worker in `cloudflare/worker.js`, which also relays the guest's network.

GitHub Actions runs lint, type checks, unit tests and the full Playwright suite on pull requests and pushes to `main`. CI downloads the pinned Android images and builds a small APK for the install test. Only a successful push build on `main` deploys the tested commit to undroid.run.

Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in the repository's Actions secrets. Give the token permission to deploy the `undroid` Worker and manage its custom domains. Copy any existing `CF_BEACON_TOKEN`, `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST` and `WEBMCP_OT_TOKEN` build values into Actions variables. Disconnect the old Workers Builds Git integration under the Worker's **Settings > Build**. Its former `pnpm run build:ci` command has been removed so it cannot publish ahead of CI.

The files in `run/` are not in git. `images.json` pins each one by SHA-256, and the build downloads them from a GitHub release. After you rebuild the kernel or the images, run `pnpm run publish-images`: it uploads `run/`'s files as a new release and rewrites `images.json`. Commit that file, and the next push deploys the new images.

Agents reach the page's tools through WebMCP in Chrome during its origin trial. Register https://undroid.run for the WebMCP trial and set the token as the Actions variable `WEBMCP_OT_TOKEN`. The build adds it to the page as an `origin-trial` meta tag. Without it, Chrome offers WebMCP only to visitors who turned on its flag, and agents still have `window.undroid`.

Before the first deploy, set the Worker secret `WISP_SECRET` to a random value. Without it the relay answers 503.

```sh
openssl rand -base64 32 | pnpm wrangler secret put WISP_SECRET
```

The adb helper ships to npm as `@undroid-run/bridge`, so visitors run `npx @undroid-run/bridge` instead of cloning this repo. Publishing needs an npm account in the `undroid-run` organization. `pnpm run bridge:pack` copies the helper's files, with `packages/bridge/package.json` and its README, into `.build/bridge`. Raise the version in that `package.json`, then publish:

```sh
pnpm run bridge:pack
npm publish .build/bridge
```

The build downloads F-Droid's repository index, checks it against the SHA-256 in the official entry file, and publishes a searchable catalog for Android 16 on ARM64. Rebuild to refresh it. The local dev server generates the same catalog on first use. APKs stream on demand through `/fdroid/` and the page checks each APK's size and SHA-256 before installation.
