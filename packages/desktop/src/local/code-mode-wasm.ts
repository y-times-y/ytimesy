import { provideCodeModeWasmModule } from "../../../../src/server/services/code-mode-sandbox.ts";

/** run_code's QuickJS WebAssembly, base64, put in the runner bundle by build.mjs (build-options.mjs). */
declare const __YTIMESY_QUICKJS_WASM__: string | undefined;

/**
 * Hands run_code's sandbox the QuickJS WebAssembly carried in the bundle: a
 * packaged app has no node_modules beside the bundle for QuickJS to load it
 * from. Unbundled (tests run from source) QuickJS finds its own file.
 */
export function provideBundledCodeModeWasm() {
	if (typeof __YTIMESY_QUICKJS_WASM__ !== "string") return;
	const bytes = Buffer.from(__YTIMESY_QUICKJS_WASM__, "base64");
	provideCodeModeWasmModule(() => WebAssembly.compile(bytes));
}
