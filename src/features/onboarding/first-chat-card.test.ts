import { expect, it } from "vitest";
import {
	closeFirstChatCard,
	rememberFirstHello,
	takesFirstChatCard,
} from "./first-chat-card";

function browser() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
	};
}

it("goes to the first chat after the hello, and only to it", () => {
	const storage = browser();
	expect(takesFirstChatCard("a", storage)).toBe(false);
	rememberFirstHello(storage);
	expect(takesFirstChatCard("a", storage)).toBe(true);
	expect(takesFirstChatCard("b", storage)).toBe(false);
	expect(takesFirstChatCard("a", storage)).toBe(true);
});

it("never comes back once closed", () => {
	const storage = browser();
	rememberFirstHello(storage);
	takesFirstChatCard("a", storage);
	closeFirstChatCard(storage);
	rememberFirstHello(storage);
	expect(takesFirstChatCard("a", storage)).toBe(false);
	expect(takesFirstChatCard("c", storage)).toBe(false);
});
