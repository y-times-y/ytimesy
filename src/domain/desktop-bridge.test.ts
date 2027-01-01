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
	const mac = { userAgent: "Macintosh", maxTouchPoints: 0 };
	expect(
		analyticsClientContext({ appVersion: "0.1.0", platform: "darwin" }, mac),
	).toEqual({
		client: "desktop",
		desktop_version: "0.1.0",
		desktop_os: "darwin",
	});
	// Anything unexpected is not passed through.
	expect(
		analyticsClientContext(
			{ appVersion: "x <script>", platform: "plan9" },
			mac,
		),
	).toEqual({
		client: "desktop",
		desktop_version: "unknown",
		desktop_os: "other",
	});
});

it("says which system a browser runs on, in one word", async () => {
	const { analyticsClientContext } = await import("./analytics");
	const os = (userAgent: string, maxTouchPoints = 5) =>
		analyticsClientContext(null, { userAgent, maxTouchPoints });
	const pixel =
		"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
	expect(os(pixel)).toEqual({ client: "web", web_os: "android" });
	expect(
		os("Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)").web_os,
	).toBe("ios");
	const macSafari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
	expect(os(macSafari, 0).web_os).toBe("mac");
	// An iPad's Safari says it is a Mac.
	expect(os(macSafari).web_os).toBe("ios");
	expect(os("Mozilla/5.0 (Windows NT 10.0; Win64; x64)").web_os).toBe(
		"windows",
	);
	expect(os("Mozilla/5.0 (X11; Linux x86_64)").web_os).toBe("linux");
	expect(os("").web_os).toBe("other");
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
