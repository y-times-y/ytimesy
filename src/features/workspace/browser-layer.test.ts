import { describe, expect, it } from "vitest";
import { hideLeftoverPage, noteShownPage } from "./browser-layer";

function storage() {
	const kept = new Map<string, string>();
	return {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
		removeItem: (key: string) => void kept.delete(key),
	};
}

describe("a browser page left on top by an earlier page load", () => {
	it("is hidden at the next page's start, once", () => {
		const store = storage();
		const hidden: string[] = [];
		const bridge = { hide: (chatId: string) => void hidden.push(chatId) };
		hideLeftoverPage(store, bridge);
		expect(hidden).toEqual([]);
		noteShownPage(store, "chat-1");
		hideLeftoverPage(store, bridge);
		hideLeftoverPage(store, bridge);
		expect(hidden).toEqual(["chat-1"]);
	});

	it("does nothing in a web browser, or without storage", () => {
		const store = storage();
		noteShownPage(store, "chat-1");
		expect(() => hideLeftoverPage(store, undefined)).not.toThrow();
		const blocked = () => {
			throw new Error("denied");
		};
		const none = { getItem: blocked, setItem: blocked, removeItem: blocked };
		expect(() => noteShownPage(none, "chat-1")).not.toThrow();
		expect(() => hideLeftoverPage(none, { hide: blocked })).not.toThrow();
	});
});
