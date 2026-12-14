import { beforeEach, describe, expect, it } from "vitest";
import {
	APP_SCHEME_CACHE_KEY,
	APP_SCHEME_GLOBAL,
	applyCachedAppScheme,
	showAppScheme,
} from "./app-scheme";

class FakeSheet {
	text = "";
	replaceSync(text: string) {
		this.text = text;
	}
}
const store = new Map<string, string>();
let search = "";
const attributes = new Map<string, string>();
const page: Record<string, unknown> = {
	get location() {
		return { search };
	},
	localStorage: {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	},
};
const doc = {
	adoptedStyleSheets: [] as unknown[],
	documentElement: {
		getAttribute: (name: string) => attributes.get(name) ?? null,
		setAttribute: (name: string, value: string) => attributes.set(name, value),
		removeAttribute: (name: string) => attributes.delete(name),
	},
};
Object.assign(globalThis, {
	CSSStyleSheet: FakeSheet,
	document: doc,
	window: page,
});

const USER = "__user__";
const boot = () =>
	applyCachedAppScheme(
		APP_SCHEME_GLOBAL,
		APP_SCHEME_CACHE_KEY,
		"safe-mode",
		"safe",
		USER,
		"data-app-scheme",
	);
const LIGHT = "html{color:black}";

beforeEach(() => {
	store.clear();
	attributes.clear();
	search = "";
	delete page[APP_SCHEME_GLOBAL];
	delete page[USER];
	doc.adoptedStyleSheets = [];
	attributes.set("data-customization", "on");
});

describe("the built-in light look on the page", () => {
	it("turns on under the user styles, so a theme's own rules win", async () => {
		const user = new FakeSheet();
		page[USER] = user;
		doc.adoptedStyleSheets = [user];
		await showAppScheme("light", async () => LIGHT, USER);
		expect(attributes.get("data-app-scheme")).toBe("light");
		expect(doc.adoptedStyleSheets).toHaveLength(2);
		expect((doc.adoptedStyleSheets[0] as FakeSheet).text).toBe(LIGHT);
		expect(doc.adoptedStyleSheets[1]).toBe(user);
	});

	it("paints light from the first frame on the next load, only where customization is on", async () => {
		await showAppScheme("light", async () => LIGHT, USER);
		delete page[APP_SCHEME_GLOBAL];
		doc.adoptedStyleSheets = [];
		attributes.clear();
		boot();
		expect(attributes.has("data-app-scheme")).toBe(false);
		attributes.set("data-customization", "on");
		boot();
		expect(attributes.get("data-app-scheme")).toBe("light");
		expect((doc.adoptedStyleSheets[0] as FakeSheet).text).toBe(LIGHT);
	});

	it("goes away with the theme, and safe mode paints without it", async () => {
		await showAppScheme("light", async () => LIGHT, USER);
		search = "?safe-mode=1";
		delete page[APP_SCHEME_GLOBAL];
		doc.adoptedStyleSheets = [];
		attributes.clear();
		attributes.set("data-customization", "on");
		boot();
		expect(attributes.has("data-app-scheme")).toBe(false);
		search = "";
		await showAppScheme(null, async () => LIGHT, USER);
		expect(store.has(APP_SCHEME_CACHE_KEY)).toBe(false);
		boot();
		expect(attributes.has("data-app-scheme")).toBe(false);
	});

	it("a later change wins over a slow earlier one", async () => {
		let release: (css: string) => void = () => {};
		const slow = showAppScheme(
			"light",
			() => new Promise<string>((resolve) => (release = resolve)),
			USER,
		);
		await showAppScheme(null, async () => LIGHT, USER);
		release(LIGHT);
		await slow;
		expect(attributes.has("data-app-scheme")).toBe(false);
	});
});
