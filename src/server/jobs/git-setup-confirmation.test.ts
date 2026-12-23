import { describe, expect, it } from "vitest";
import { lastMessageConfirmsGitSetup } from "./device-workspace";

const YES = "confirm git setup";
/** A chat whose newest message has these words, from this writer. */
const chat = (text: string, sentBy?: string) => ({
	history: async () => ({
		messages: [
			{ role: "user", content: "add a page" },
			{ role: "user", content: text },
		],
		items: [
			{ id: "1", kind: "userMessage", text: "add a page", sentBy: "person" },
			{ id: "2", kind: "agentMessage", text: "The folder is large." },
			{
				id: "3",
				kind: "userMessage",
				text,
				...(sentBy ? { sentBy } : {}),
			},
		],
	}),
});

describe("confirming git setup in a large folder", () => {
	it("takes the person's own words", async () => {
		expect(await lastMessageConfirmsGitSetup(chat(YES, "person"))).toBe(true);
		expect(
			await lastMessageConfirmsGitSetup(chat(" Confirm git setup. ", "person")),
		).toBe(true);
		expect(await lastMessageConfirmsGitSetup(chat("no", "person"))).toBe(false);
	});
	it.each(["super-agent", "helper", "lead", "wake", "app", undefined])(
		"refuses the same words written by %s",
		async (sentBy) => {
			expect(await lastMessageConfirmsGitSetup(chat(YES, sentBy))).toBe(false);
		},
	);
	it("does not take an earlier yes of the person's when something else came after it", async () => {
		const items = [
			{ id: "1", kind: "userMessage", text: YES, sentBy: "person" },
			{ id: "2", kind: "userMessage", text: "go on", sentBy: "super-agent" },
		];
		expect(
			await lastMessageConfirmsGitSetup({
				history: async () => ({ messages: [], items }),
			} as never),
		).toBe(false);
	});
});
