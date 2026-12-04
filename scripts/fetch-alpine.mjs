// SPDX-License-Identifier: MIT
// Download the Alpine image this page boots and put it in distros/.
// The file name is pinned in web/android.js and has to match the image
// published with the installed unkernel version.
//   pnpm run fetch-alpine
import { mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchDistro } from "unkernel/node";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const js = readFileSync(join(root, "web/android.js"), "utf8");
const name = /const DISTRO = "\/distros\/([^"]+)"/.exec(js)?.[1];
if (!name) throw new Error("web/android.js does not pin a distro file");

const got = await fetchDistro("alpine");
if (basename(got) !== name) {
	throw new Error(`this unkernel published ${basename(got)}, and web/android.js asks for ${name}`);
}
const dest = join(root, "distros", name);
mkdirSync(dirname(dest), { recursive: true });
rmSync(dest, { force: true });
symlinkSync(got, dest);
console.log(dest);
