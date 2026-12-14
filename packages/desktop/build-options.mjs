// The esbuild options the desktop's Node bundles share (build.mjs), kept apart
// so a test can bundle with exactly them (src/local/runner-bundle.test.ts).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The bundles are CommonJS, where esbuild leaves `import.meta` empty: an ES
 * module dependency that calls createRequire(import.meta.url) or
 * fileURLToPath(import.meta.url) then throws "The argument 'filename' must be
 * a file URL object, file URL string, or absolute path string. Received
 * undefined" (run_code's QuickJS did, so every run_code on this computer
 * failed). Each bundle's own file URL stands in for it.
 */
export const importMetaUrlShim = {
	define: { "import.meta.url": "__ytimesyImportMetaUrl" },
	banner: {
		js: 'var __ytimesyImportMetaUrl = require("node:url").pathToFileURL(__filename).href;',
	},
};

/**
 * run_code's QuickJS WebAssembly, carried inside the runner bundle (a packaged
 * app has no node_modules to find it in): src/local/code-mode-wasm.ts hands it
 * to the sandbox.
 */
export function quickjsWasmDefine() {
	const entry = createRequire(here("../../package.json")).resolve(
		"@jitl/quickjs-wasmfile-release-sync",
	);
	const bytes = readFileSync(join(dirname(entry), "emscripten-module.wasm"));
	return { __YTIMESY_QUICKJS_WASM__: JSON.stringify(bytes.toString("base64")) };
}
