import { describe, expect, it } from "vitest";
import { INTERNAL_EVENT_PREFIX } from "./child-task-activity";
import {
	cleanNextSuggestion,
	nextSuggestionAllowed,
	nextSuggestionsCookieOn,
	shownNextSuggestion,
} from "./next-suggestion";
import type { SessionItem } from "./session-item";

const user = (extra: Record<string, unknown> = {}, id = "u1") =>
	({ kind: "userMessage", id, text: "Fix the bug", ...extra }) as SessionItem;
const answer = {
	kind: "agentMessage",
	id: "a1",
	text: "Fixed.",
} as SessionItem;

describe("cleanNextSuggestion", () => {
	it("keeps a short line and drops quotes around it", () => {
		expect(cleanNextSuggestion('  "Now add a test for it"\n')).toBe(
			"Now add a test for it",
		);
	});
	it.each([
		"",
		"   ",
		"-",
		"—",
		"...",
		"…",
		"None",
		"NONE.",
		"nothing",
		"two\nlines",
		"<thinking>",
		"one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone",
		"x".repeat(161),
	])("discards %j", (text) => {
		expect(cleanNextSuggestion(text)).toBeNull();
	});
});

describe("nextSuggestionAllowed", () => {
	const base = {
		wanted: true,
		helper: false,
		items: [user(), answer],
	};
	it("allows a finished turn of a chat a person uses", () => {
		expect(nextSuggestionAllowed(base)).toBe(true);
	});
	it.each([
		["the setting is off", { wanted: false }],
		["a helper thread", { helper: true }],
		[
			"an agent woke the turn",
			{
				items: [user({ text: `${INTERNAL_EVENT_PREFIX}1` }), answer],
			},
		],
		[
			"a follow-up is queued",
			{ items: [user(), answer, user({ queued: true }, "u2")] },
		],
		[
			"a plan waits",
			{
				items: [
					user(),
					{ kind: "planProposal", id: "p", text: "plan" } as SessionItem,
				],
			},
		],
		[
			"a question waits",
			{
				items: [user(), { kind: "userQuestion", id: "q" } as SessionItem],
			},
		],
		[
			"the turn errored",
			{
				items: [
					user(),
					{ kind: "error", id: "e", message: "no" } as SessionItem,
				],
			},
		],
	])("refuses when %s", (_name, change) => {
		expect(nextSuggestionAllowed({ ...base, ...change })).toBe(false);
	});
});

describe("shownNextSuggestion", () => {
	const suggested = user({
		nextSuggestion: { chatId: "c1", text: "Add a test" },
	});
	const view = {
		chatId: "c1",
		turnStatus: "completed" as const,
		items: [suggested, answer],
		draft: "",
		attachments: 0,
	};
	it("shows the last turn's suggestion in its own chat", () => {
		expect(shownNextSuggestion(view)).toBe("Add a test");
		expect(shownNextSuggestion({ ...view, turnStatus: "idle" })).toBe(
			"Add a test",
		);
	});
	it.each([
		["another chat", { chatId: "c2" }],
		["a running turn", { turnStatus: "running" as const }],
		["a failed turn", { turnStatus: "failed" as const }],
		["a draft", { draft: "h" }],
		["an attachment", { attachments: 1 }],
		["a newer message", { items: [suggested, answer, user({}, "u2")] }],
		[
			"a stopped turn",
			{
				items: [
					suggested,
					{ kind: "notice", id: "n", message: "Stopped" } as SessionItem,
					{ kind: "error", id: "e", message: "x" } as SessionItem,
				],
			},
		],
	])("shows nothing for %s", (_name, change) => {
		expect(shownNextSuggestion({ ...view, ...change })).toBeNull();
	});
	it("takes one delivered beside the items (a chat on this computer)", () => {
		expect(
			shownNextSuggestion({
				...view,
				items: [user(), answer],
				local: { chatId: "c1", messageId: "u1", text: "Run it" },
			}),
		).toBe("Run it");
		expect(
			shownNextSuggestion({
				...view,
				items: [user(), answer, user({}, "u2")],
				local: { chatId: "c1", messageId: "u1", text: "Run it" },
			}),
		).toBeNull();
	});
});

describe("nextSuggestionsCookieOn", () => {
	it("is on only when this web app said so", () => {
		expect(nextSuggestionsCookieOn("a=1; ytimesy-suggest=1")).toBe(true);
		expect(nextSuggestionsCookieOn("ytimesy-suggest=0")).toBe(false);
		expect(nextSuggestionsCookieOn(null)).toBe(false);
	});
});
