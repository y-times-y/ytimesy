import { afterEach, describe, expect, it, vi } from "vitest";
import { phoneAppPage } from "#/domain/phone-app-page";
import { analyticsAllowed } from "./client";
import { openedFromPhoneApp } from "./phone-app-page";

function open(href: string, held = new Map<string, string>()) {
	vi.stubGlobal("window", {
		location: new URL(href),
		sessionStorage: {
			getItem: (key: string) => held.get(key) ?? null,
			setItem: (key: string, value: string) => held.set(key, value),
		},
	});
	return held;
}

describe("a page the phone app opened", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("is its sign-in sheet and the pages its Settings open", () => {
		for (const href of [
			"https://ytimesy.com/auth/sign-in?redirectTo=%2Fapp-sign-in",
			"https://ytimesy.com/app-sign-in",
			phoneAppPage("https://ytimesy.com", "/privacy"),
		]) {
			open(href);
			expect(openedFromPhoneApp(), href).toBe(true);
			expect(analyticsAllowed(), href).toBe(false);
		}
	});

	it("stays one on the next page of the same tab", () => {
		const held = open(
			"https://ytimesy.com/auth/sign-in?redirectTo=%2Fapp-sign-in",
		);
		openedFromPhoneApp();
		open("https://ytimesy.com/auth/sign-up", held);
		expect(openedFromPhoneApp()).toBe(true);
	});

	it("is not an ordinary visit", () => {
		open("https://ytimesy.com/auth/sign-in?redirectTo=%2Fprojects");
		expect(openedFromPhoneApp()).toBe(false);
	});
});
