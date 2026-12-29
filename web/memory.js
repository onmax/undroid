// SPDX-License-Identifier: MIT

/**
 * Android's memory in MiB where the visitor picked none. With 2 GB for Android
 * the tab takes about 4 GB, with 1 GB about 3. Safari and Firefox do not tell
 * the device's memory; there, only phones count as small.
 * @param {{ deviceMemory?: number, userAgent: string }} device
 */
export function defaultMemory({ deviceMemory, userAgent }) {
	const small = deviceMemory ? deviceMemory <= 4 : /iPhone|Android.*Mobile/.test(userAgent);
	return small ? 1024 : 2048;
}
