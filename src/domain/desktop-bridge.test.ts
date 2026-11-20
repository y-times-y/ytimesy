import { afterEach, expect, it, vi } from "vitest";
import {
	DESKTOP_BRIDGE_VERSION,
	DESKTOP_MARK_SCRIPT,
	desktopBridge,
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
