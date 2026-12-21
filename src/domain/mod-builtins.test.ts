import { describe, expect, it } from "vitest";
import {
	loadModBuiltins,
	MOD_SHADERS_PATH,
	needsModBuiltins,
} from "./mod-builtins";
import { modPageDocument } from "./mod-frame";

const PAGE = `<!doctype html><html><body><div id="bg"></div><script src="${MOD_SHADERS_PATH}"></script><script>ytimesyShaders.mount(document.getElementById("bg"), "meshGradient")</script></body></html>`;

describe("built-in files for a mod's page", () => {
	it("a page that does not name them needs nothing", () => {
		expect(needsModBuiltins("<p>hi</p>")).toBe(false);
	});

	it("inlines the shader bundle where the page names it, once loaded, and loads nothing from the network", async () => {
		expect(needsModBuiltins(PAGE)).toBe(true);
		// Not loaded yet: the tag stays as written (the host waits for the load).
		expect(modPageDocument(PAGE, {})).toContain(`src="${MOD_SHADERS_PATH}"`);
		await loadModBuiltins(PAGE);
		expect(needsModBuiltins(PAGE)).toBe(false);
		const doc = modPageDocument(PAGE, {});
		expect(doc).not.toContain(`src="${MOD_SHADERS_PATH}"`);
		expect(doc).toContain("ytimesyShaders");
		expect(doc).toContain("script-src 'unsafe-inline'");
		expect(doc).not.toMatch(/<script[^>]*\bsrc=/i);
	});

	it("a mod cannot shadow the built-in file with its own", async () => {
		await loadModBuiltins(PAGE);
		const doc = modPageDocument(PAGE, { [MOD_SHADERS_PATH]: "alert('mine')" });
		expect(doc).not.toContain("alert('mine')");
	});

	it("the bundle is self-contained: no network address in its code but the licence's", async () => {
		const { MOD_SHADERS_SOURCE } = await import("./mod-shaders-bundle");
		expect(MOD_SHADERS_SOURCE).not.toMatch(
			/\bfetch\(|XMLHttpRequest|importScripts|WebSocket/,
		);
		expect(MOD_SHADERS_SOURCE.length).toBeLessThan(120_000);
	});
});
