import { expect, it } from "vitest";
import {
	createReturnedMessages,
	draftWithReturned,
	type ReturnedMessage,
} from "./returned-message";

function setup() {
	const saved = new Map<string, string>();
	const returned = createReturnedMessages({
		load: (key) => saved.get(key) ?? "",
		save: (key, text) => void saved.set(key, text),
	});
	return { saved, returned };
}

it("puts an unsent message before what was typed since", () => {
	expect(draftWithReturned("", "unsent")).toBe("unsent");
	expect(draftWithReturned("typed since", "unsent")).toBe(
		"unsent\n\ntyped since",
	);
	expect(draftWithReturned("typed since", "")).toBe("typed since");
});

it("goes to its own chat's box when that is on the page", () => {
	const { saved, returned } = setup();
	const got: ReturnedMessage[] = [];
	returned.show("a", (message) => got.push(message));
	returned.giveBack("a", { text: "unsent", files: [] });
	expect(got).toEqual([{ text: "unsent", files: [] }]);
	expect(saved.size).toBe(0);
});

it("waits as the chat's draft, with its files, while another chat is open", () => {
	const { saved, returned } = setup();
	const other: ReturnedMessage[] = [];
	const leave = returned.show("a", () => {});
	leave();
	returned.show("b", (message) => other.push(message));
	saved.set("a", "typed before leaving");
	const file = new File(["x"], "notes.txt");
	returned.giveBack("a", { text: "unsent", files: [file] });
	expect(other).toEqual([]);
	expect(saved.get("a")).toBe("unsent\n\ntyped before leaving");
	const back: ReturnedMessage[] = [];
	returned.show("a", (message) => back.push(message));
	expect(back).toEqual([{ text: "", files: [file] }]);
});
