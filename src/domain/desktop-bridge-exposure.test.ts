import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRELOAD_ARGUMENT } from "../../packages/desktop/src/channels";
import { classifyNavigation } from "../../packages/desktop/src/navigation";

/**
 * The preload (packages/desktop/src/preload.ts) decides, page by page, whether
 * `window.ytimesyDesktop` exists. This runs the real file against the origins
 * a window can show: only the app's exact origin may get the bridge.
 */
const APP = "https://ytimesy.com";
const ELECTRON_IDS = ["electron"];
try {
	ELECTRON_IDS.push(
		createRequire(
			new URL("../../packages/desktop/package.json", import.meta.url),
		).resolve("electron"),
	);
} catch {
	// Not installed here: the bare name is the only id.
}

async function bridgeFor(origin: string, protocol = "https:") {
	const exposed: Record<string, unknown> = {};
	vi.resetModules();
	const electron = () => ({
		contextBridge: {
			exposeInMainWorld: (name: string, value: unknown) => {
				exposed[name] = value;
			},
		},
		ipcRenderer: { invoke: vi.fn(), send: vi.fn(), on: vi.fn() },
	});
	// The preload resolves `electron` from packages/desktop, which has the real
	// package installed: mock that path too, not only the bare name.
	for (const id of ELECTRON_IDS) vi.doMock(id, electron);
	vi.stubGlobal("window", { location: { origin, protocol } });
	vi.stubGlobal("process", {
		...process,
		platform: "darwin",
		argv: [`--${PRELOAD_ARGUMENT.appOrigin}=${APP}`],
	});
	await import("../../packages/desktop/src/preload");
	return exposed.ytimesyDesktop;
}

afterEach(() => {
	vi.unstubAllGlobals();
	for (const id of ELECTRON_IDS) vi.doUnmock(id);
});

describe("which pages of the window get the desktop bridge", () => {
	it("gives it to the app's own origin", async () => {
		expect(await bridgeFor(APP)).toBeDefined();
	});

	for (const origin of [
		"https://preview.ytimesy.com",
		"https://ytimesy-pv-0123456789abcdef01234567-3000.ytimesy.com",
		"https://evil.example",
		"https://ytimesy.com.evil.example",
		"http://ytimesy.com",
		"https://ytimesy.com:8443",
		"https://accounts.google.com",
		"null", // data: pages, sandboxed frames and file: pages report this
	])
		it(`gives nothing to ${origin}`, async () => {
			expect(await bridgeFor(origin)).toBeUndefined();
		});

	// Finding X1 (reported, not fixed here: packages/desktop/src is another
	// engineer's). Chromium and Node report a blob: page's origin as its
	// creator's, so a top-level blob:https://ytimesy.com/<id> page counts as
	// the app: navigation.ts classifies it "app" and the preload exposes the
	// bridge to it. The canvas "Open in new tab" page is such a blob (script
	// free, canvas in a sandboxed frame), so nothing exploits it today. These
	// flip to plain tests once the preload checks location.protocol and
	// classifyNavigation blocks blob:.
	it("gives nothing to a blob: page of the app", async () => {
		expect(await bridgeFor(APP, "blob:")).toBeUndefined();
	});

	it("does not treat a blob: URL as an app page", () => {
		expect(
			classifyNavigation(
				`blob:${APP}/0b0e8f2a-0000-4000-8000-000000000000`,
				APP,
			),
		).toBe("block");
	});
});
