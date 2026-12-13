import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	applyCachedUserStyles,
	SAFE_MODE_PARAM,
	showUserStyles,
	USER_STYLES_CACHE_KEY,
	USER_STYLES_GLOBAL,
	userStylesSheet,
	WEB_SAFE_MODE_KEY,
} from "./user-styles";

/** The few page APIs the styles use: constructable sheets, storage and the address. */
class FakeSheet {
	text = "";
	replaceSync(text: string) {
		this.text = text;
	}
}
const fake = {
	store: new Map<string, string>(),
	search: "",
};
const page: Record<string, unknown> = {
	get location() {
		return { search: fake.search };
	},
	history: {
		replaceState: (_state: unknown, _title: string, url: string) => {
			fake.search = url.includes("?") ? url.slice(url.indexOf("?")) : "";
		},
	},
	localStorage: {
		getItem: (key: string) => fake.store.get(key) ?? null,
		setItem: (key: string, value: string) => fake.store.set(key, value),
		removeItem: (key: string) => fake.store.delete(key),
		clear: () => fake.store.clear(),
	},
};
Object.assign(globalThis, {
	CSSStyleSheet: FakeSheet,
	document: { adoptedStyleSheets: [] },
	window: page,
});
const newPage = () => {
	delete page[USER_STYLES_GLOBAL];
	(
		globalThis as unknown as { document: { adoptedStyleSheets: unknown[] } }
	).document.adoptedStyleSheets = [];
};

const boot = () =>
	applyCachedUserStyles(
		USER_STYLES_GLOBAL,
		USER_STYLES_CACHE_KEY,
		SAFE_MODE_PARAM,
		WEB_SAFE_MODE_KEY,
	);
const sheet = () =>
	(page[USER_STYLES_GLOBAL] as FakeSheet | undefined)?.text ?? null;

beforeEach(() => {
	newPage();
	window.localStorage.clear();
	window.history.replaceState(null, "", "/");
});
afterEach(() => window.localStorage.clear());

describe("user styles", () => {
	it("joins the files in order, each named", () => {
		expect(
			userStylesSheet([
				{ path: "styles/a.css", css: "a{}" },
				{ path: "styles/b.css", css: "b{}" },
			]),
		).toBe("/* styles/a.css */\na{}\n/* styles/b.css */\nb{}");
	});

	it("the first paint already has the last styles (no snap when the page runs)", () => {
		showUserStyles(":root{--app-bg:red}");
		newPage();
		boot();
		expect(sheet()).toBe(":root{--app-bg:red}");
	});

	it("safe mode in the address or the web switch paints without them", () => {
		showUserStyles(":root{--app-bg:red}");
		newPage();
		window.history.replaceState(null, "", `/?${SAFE_MODE_PARAM}=1`);
		boot();
		expect(sheet()).toBe("");
		newPage();
		window.history.replaceState(null, "", "/");
		window.localStorage.setItem(WEB_SAFE_MODE_KEY, "1");
		boot();
		expect(sheet()).toBe("");
	});

	it("empty styles clear the cache", () => {
		showUserStyles("a{}");
		showUserStyles("");
		expect(window.localStorage.getItem(USER_STYLES_CACHE_KEY)).toBeNull();
	});
});
