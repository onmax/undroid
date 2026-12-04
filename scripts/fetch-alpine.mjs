// SPDX-License-Identifier: MIT
// Download the Alpine image this page boots and put it in distros/.
// The file name is pinned in web/files.js and has to match the image
// published with the installed unkernel version.
//   pnpm run fetch-alpine
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchDistro } from "unkernel/node";
import { DISTRO_FILE } from "../web/files.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const name = DISTRO_FILE;

const got = await fetchDistro("alpine");
if (basename(got) !== name) {
	throw new Error(`this unkernel published ${basename(got)}, and web/files.js asks for ${name}`);
}
const dest = join(root, "distros", name);
mkdirSync(dirname(dest), { recursive: true });
rmSync(dest, { force: true });
symlinkSync(got, dest);
console.log(dest);
