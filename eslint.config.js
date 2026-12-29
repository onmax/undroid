import js from "@eslint/js";
import globals from "globals";

export default [
	{ ignores: ["node_modules/", ".build/", "run/", "distros/", "test-results/", "playwright-report/"] },
	js.configs.recommended,
	{ rules: { "no-empty": ["error", { allowEmptyCatch: true }] } },
	{
		files: ["web/android.js", "web/fdroid.js", "web/session-facts.js", "web/screen-page.js", "web/settings.js", "web/memory.js", "web/support.js", "web/guest-files.js", "web/disk-sync.js", "web/agent/**/*.js", "web/camera/**/*.js", "web/computer/**/*.js"],
		languageOptions: { globals: globals.browser },
	},
	{
		files: ["web/sw.js"],
		languageOptions: { sourceType: "script", globals: globals.serviceworker },
	},
	{
		files: ["cloudflare/**/*.js"],
		languageOptions: {
			globals: { ...globals.serviceworker, HTMLRewriter: "readonly", WebSocketPair: "readonly" },
		},
	},
	{
		files: ["scripts/**/*.mjs", "test/**/*.mjs", "*.config.js"],
		languageOptions: { globals: globals.node },
	},
	{
		files: ["test/e2e/**/*.mjs"],
		languageOptions: { globals: { ...globals.node, ...globals.browser } },
	},
];
