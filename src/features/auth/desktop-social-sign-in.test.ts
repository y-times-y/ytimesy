import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
	current: null as null | {
		version: number;
		signIn?: (provider: string) => Promise<void>;
	},
}));
vi.mock("#/domain/desktop-bridge", () => ({
	desktopBridge: () => bridge.current,
}));

import {
	desktopSignInState,
	resetDesktopSignIn,
	startDesktopSocialSignIn,
} from "./desktop-social-sign-in";

const assign = vi.fn();
const location = { pathname: "/", assign };
beforeEach(() => {
	bridge.current = null;
	resetDesktopSignIn();
	assign.mockReset();
	location.pathname = "/";
	vi.stubGlobal("window", { location });
});
afterEach(() => vi.unstubAllGlobals());

describe("social sign-in on the desktop", () => {
	it("is not handled on the web: the web client does the sign-in", () => {
		expect(startDesktopSocialSignIn("github")).toBe(false);
		expect(desktopSignInState()).toEqual({ starting: null, failed: false });
	});

	it("opens the real browser through the bridge and shows the pending state", () => {
		const signIn = vi.fn(() => new Promise<void>(() => undefined));
		bridge.current = { version: 1, signIn };
		expect(startDesktopSocialSignIn("google")).toBe(true);
		expect(signIn).toHaveBeenCalledWith("google");
		expect(desktopSignInState()).toEqual({
			starting: "google",
			failed: false,
		});
	});

	it("says so when the browser could not be opened, and allows a retry", async () => {
		bridge.current = {
			version: 1,
			signIn: () => Promise.reject(new Error("x")),
		};
		startDesktopSocialSignIn("github");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(desktopSignInState()).toEqual({ starting: null, failed: true });
		bridge.current = {
			version: 1,
			signIn: () => new Promise<void>(() => undefined),
		};
		startDesktopSocialSignIn("github");
		expect(desktopSignInState()).toEqual({
			starting: "github",
			failed: false,
		});
	});

	it("an older app without the bridge call falls back to the web sign-in page", () => {
		bridge.current = { version: 1 };
		expect(startDesktopSocialSignIn("github")).toBe(true);
		expect(assign).toHaveBeenCalledWith("/auth/sign-in");
	});

	it("an older app already on a sign-in page lets the web client go on", () => {
		bridge.current = { version: 1 };
		location.pathname = "/auth/sign-in";
		expect(startDesktopSocialSignIn("github")).toBe(false);
		expect(assign).not.toHaveBeenCalled();
	});
});
