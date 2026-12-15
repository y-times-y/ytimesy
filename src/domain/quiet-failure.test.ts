import { describe, expect, it } from "vitest";
import {
	looksLikeErrorToast,
	modelMismatch,
	parseQuietFailureEvent,
	QUIET_FAILURE_KINDS,
	quietFailureEvent,
	quietFailureSummaryComment,
	quietFailureSummaryRows,
} from "./quiet-failure";

const context = {
	build: "b-2026-12-12-abc123",
	client: "desktop" as const,
	clientVersion: "0.9.4",
	path: "/projects/ytimesy-28/thread/7039b1f9-2fc1-4745-ae4f-5d71685d82b1?q=secret#x",
};

describe("a quiet failure event", () => {
	it("says what was attempted, the build, the client and its version, and the route kind", () => {
		expect(
			quietFailureEvent({ kind: "no-effect", control: "model-pick" }, context),
		).toEqual({
			kind: "no-effect",
			control: "model-pick",
			build: "b-2026-12-12-abc123",
			client: "desktop",
			clientVersion: "0.9.4",
			routeKind: "/projects/:x/thread/:x",
		});
	});

	it("keeps no chat id, project name, query, title, message or path on disk", () => {
		const event = quietFailureEvent(
			{
				kind: "page-error",
				error: Object.assign(
					new Error("Fix the parser in /Users/het/code/app/src/a.ts please"),
					{ name: "TypeError" },
				),
				// Anything else a caller adds is dropped.
				...({
					title: "My secret chat",
					text: "hello",
					folder: "/Users/het/code",
				} as object),
			} as never,
			context,
		);
		const text = JSON.stringify(event);
		for (const secret of [
			"7039b1f9",
			"ytimesy-28",
			"secret",
			"parser",
			"/Users",
			"My secret chat",
			"hello",
		])
			expect(text).not.toContain(secret);
		expect(event).toMatchObject({
			kind: "page-error",
			errorClass: "TypeError",
		});
	});

	it("turns a word outside the lists into nothing, and a sentence put in an error name into Error", () => {
		const event = quietFailureEvent(
			{
				kind: "no-effect",
				control: "delete everything" as never,
				field: "title" as never,
				error: { name: "sk-ant-api03-very-secret" },
			},
			{ ...context, client: "web", clientVersion: "x".repeat(200) },
		);
		expect(event.control).toBe("none");
		expect(event.field).toBeUndefined();
		expect(event.errorClass).toBe("Error");
		expect(event.clientVersion).toBeUndefined();
		expect(event.client).toBe("web");
	});

	it("an unknown kind is not an event", () => {
		expect(() =>
			quietFailureEvent({ kind: "chat-text" as never }, context),
		).toThrow();
		expect(QUIET_FAILURE_KINDS).toEqual([
			"no-effect",
			"send-undelivered",
			"state-mismatch",
			"error-toast",
			"page-error",
		]);
	});
});

describe("what the server accepts", () => {
	it("an event the page built", () => {
		const event = quietFailureEvent(
			{ kind: "state-mismatch", field: "place" },
			context,
		);
		expect(parseQuietFailureEvent(event)).toEqual(event);
	});

	it("refuses an unknown field, free text, or a long value", () => {
		const event = quietFailureEvent(
			{ kind: "no-effect", control: "send" },
			context,
		);
		expect(parseQuietFailureEvent({ ...event, message: "hi" })).toBeNull();
		expect(
			parseQuietFailureEvent({ ...event, routeKind: "/thread/My chat title" }),
		).toBeNull();
		expect(
			parseQuietFailureEvent({ ...event, build: "b".repeat(100) }),
		).toBeNull();
		expect(parseQuietFailureEvent("nope")).toBeNull();
	});
});

describe("an error toast", () => {
	it("is a toast of the error type, or one whose words say something failed", () => {
		expect(looksLikeErrorToast({ type: "error", text: "" })).toBe(true);
		expect(looksLikeErrorToast({ type: "", text: "Could not rename." })).toBe(
			true,
		);
		expect(
			looksLikeErrorToast({
				type: "",
				text: "Couldn't copy to the clipboard.",
			}),
		).toBe(true);
		expect(
			looksLikeErrorToast({ type: "success", text: "Copied the last reply." }),
		).toBe(false);
		expect(
			looksLikeErrorToast({ type: "", text: "Moved to this computer." }),
		).toBe(false);
	});
});

describe("the model a chat shows against the one it holds", () => {
	const base = {
		shown: "claude-sonnet",
		held: "claude-opus",
		pickedInPage: "",
		busy: false,
	};
	it("differs: the chat holds one model and the composer shows another, with no pick of the person's", () => {
		expect(modelMismatch(base)).toBe(true);
	});
	it("does not differ while the person's own pick waits for the next send, while a turn runs, or with nothing held", () => {
		expect(modelMismatch({ ...base, pickedInPage: "claude-sonnet" })).toBe(
			false,
		);
		expect(modelMismatch({ ...base, busy: true })).toBe(false);
		expect(modelMismatch({ ...base, held: "" })).toBe(false);
		expect(modelMismatch({ ...base, shown: "" })).toBe(false);
		expect(modelMismatch({ ...base, shown: "claude-opus" })).toBe(false);
	});
	it("a pick equal to what the chat holds does not explain another model shown", () => {
		expect(modelMismatch({ ...base, pickedInPage: "claude-opus" })).toBe(true);
	});
});

describe("the daily summary", () => {
	it("top quiet failures by kind and build, most first", () => {
		const rows = quietFailureSummaryRows([
			{
				kind: "no-effect",
				control: "send",
				field: null,
				client: "desktop",
				build: "b1",
				n: 3,
				reporters: 2,
			},
			{
				kind: "error-toast",
				control: "none",
				field: null,
				client: "web",
				build: "b1",
				n: 9,
				reporters: 4,
			},
			{
				kind: "state-mismatch",
				control: "none",
				field: "place",
				client: "desktop",
				build: "b2",
				n: 1,
				reporters: 1,
			},
		]);
		expect(rows.split("\n")).toEqual([
			"| Kind | What | Client | Build | Count | People |",
			"| --- | --- | --- | --- | ---: | ---: |",
			"| error-toast | none | web | b1 | 9 | 4 |",
			"| no-effect | send | desktop | b1 | 3 | 2 |",
			"| state-mismatch | place | desktop | b2 | 1 | 1 |",
		]);
		expect(quietFailureSummaryRows([])).toBe("No quiet failures reported.");
	});
});

describe("the daily comment", () => {
	it("is dated in Pacific time and names the window", () => {
		const text = quietFailureSummaryComment(
			[
				{
					kind: "page-error",
					control: "none",
					field: null,
					client: "web",
					build: "b9",
					n: 2,
					reporters: 2,
				},
			],
			24,
			Date.UTC(2026, 11, 12, 15, 0),
		);
		expect(text.split("\n")[0]).toBe(
			"Quiet failures, last 24 hours (Dec 12, 2026, 7:00 AM PST)",
		);
		expect(text).toContain("| page-error | none | web | b9 | 2 | 2 |");
	});
});
