/**
 * Files the app itself offers a mod's page at fixed paths, so a mod can use
 * them with no network and nothing of its own to ship:
 *
 *   <script src="ytimesy/shaders.js"></script>
 *
 * gives the page `ytimesyShaders` (Paper Shaders with a small `mount`, see
 * scripts/mod-shaders/entry.ts). The page names the file like one of its own;
 * mod-frame.ts inlines it, as it does the mod's own scripts, so the frame still
 * loads nothing from anywhere. The code is loaded only when a page asks.
 */
export const MOD_SHADERS_PATH = "ytimesy/shaders.js";

const loaded: Record<string, string> = {};

/** The built-in files loaded so far, by path. */
export const modBuiltinFiles = (): Readonly<Record<string, string>> => loaded;

/** Whether this page names a built-in file that is not loaded yet. */
export function needsModBuiltins(html: string) {
	return html.includes(MOD_SHADERS_PATH) && !(MOD_SHADERS_PATH in loaded);
}

/** Loads what the page names (a no-op when it names nothing, or it is loaded). */
export async function loadModBuiltins(html: string) {
	if (!needsModBuiltins(html)) return;
	const { MOD_SHADERS_SOURCE } = await import("./mod-shaders-bundle");
	loaded[MOD_SHADERS_PATH] = MOD_SHADERS_SOURCE;
}
