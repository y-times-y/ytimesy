import { afterEach, expect, it, vi } from "vitest";
import {
	DESKTOP_BRIDGE_VERSION,
	DESKTOP_MARK_SCRIPT,
	desktopBridge,
	isDesktopUserAgent,
} from "./desktop-bridge";

afterEach(() => vi.unstubAllGlobals());

function page(bridge: unknown) {
	const attributes = new Map<string, string>();
	vi.stubGlobal("window", { ytimesyDesktop: bridge });
	vi.stubGlobal("document", {
		documentElement: {
			setAttribute: (name: string, value: string) =>
				attributes.set(name, value),
		},
	});
	return attributes;
}

it("marks <html> before the first paint only in a desktop app it understands", () => {
	const marked = page({ version: DESKTOP_BRIDGE_VERSION });
	new Function(DESKTOP_MARK_SCRIPT)();
	expect(marked.has("data-desktop")).toBe(true);
	expect(desktopBridge()).not.toBeNull();

	const browser = page(undefined);
	new Function(DESKTOP_MARK_SCRIPT)();
	expect(browser.has("data-desktop")).toBe(false);
	expect(desktopBridge()).toBeNull();

	const older = page({ version: 0 });
	new Function(DESKTOP_MARK_SCRIPT)();
	expect(older.has("data-desktop")).toBe(false);
	expect(desktopBridge()).toBeNull();
});

it("tags analytics with the desktop app's version and OS only", async () => {
	const { analyticsClientContext } = await import("./analytics");
	expect(analyticsClientContext(null)).toEqual({ client: "web" });
	expect(
		analyticsClientContext({ appVersion: "0.1.0", platform: "darwin" }),
	).toEqual({
		client: "desktop",
		desktop_version: "0.1.0",
		desktop_os: "darwin",
	});
	// Anything unexpected is not passed through.
	expect(
		analyticsClientContext({ appVersion: "x <script>", platform: "plan9" }),
	).toEqual({
		client: "desktop",
		desktop_version: "unknown",
		desktop_os: "other",
	});
});

it("knows the desktop app from its user agent, so the server can draw its first paint", () => {
	expect(
		isDesktopUserAgent(
			"Mozilla/5.0 (Macintosh) ytimesy-desktop/1.2.3 Electron/30",
		),
	).toBe(true);
	expect(isDesktopUserAgent("Mozilla/5.0 (Macintosh) Safari/605")).toBe(false);
	expect(isDesktopUserAgent(null)).toBe(false);
});
