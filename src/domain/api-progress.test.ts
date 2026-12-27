import { describe, expect, it } from "vitest";
import {
	applyApiProgress,
	recordedContextUsage,
	shownContext,
} from "./api-progress";
import { SessionItemId } from "./ids";
import { type SessionItem, sessionItemsFromUnknown } from "./session-item";

it("retains tool inputs and results for inspection", () => {
	const started = applyApiProgress([], "turn", {
		type: "tool-call",
		id: "call",
		name: "bash",
		input: { command: "pnpm test" },
	});
	const completed = applyApiProgress(started, "turn", {
		type: "tool-result",
		id: "call",
		name: "bash",
		output: { stdout: "3 tests passed", exitCode: 0 },
	});
	expect(completed[0]).toMatchObject({
		input: expect.stringContaining("pnpm test"),
		output: expect.stringContaining("3 tests passed"),
	});
});

it("settles a failed tool call instead of leaving its spinner running", () => {
	const started = applyApiProgress([], "turn", {
		type: "tool-call",
		id: "call",
		name: "read_file",
		input: {},
	});
	const settled = applyApiProgress(started, "turn", {
		type: "tool-result",
		id: "call",
		name: "read_file",
		output: null,
		failed: true,
	});
	expect(settled).toEqual([
		{
			kind: "dynamicToolCall",
			id: "turn:call",
			tool: "read_file",
			status: "failed",
			input: "{}",
			output: "null",
		},
	]);
});

it("updates only the current turn and persists current context independently of cumulative usage", () => {
	const items: SessionItem[] = [
		{ kind: "userMessage", id: SessionItemId("old"), text: "old" },
		{ kind: "userMessage", id: SessionItemId("current"), text: "current" },
	];
	let updated = applyApiProgress(items, "turn", {
		type: "context",
		compacting: false,
		context: { last: { totalTokens: 500 }, modelContextWindow: 272000 },
	});
	updated = applyApiProgress(updated, "turn", {
		type: "context",
		compacting: false,
		context: { last: { totalTokens: 100 }, modelContextWindow: 272000 },
	});
	updated = applyApiProgress(updated, "turn", {
		type: "usage",
		usage: {
			inputTokens: 600,
			outputTokens: 20,
			uncachedInputTokens: 600,
			cacheReadTokens: 0,
			cacheWriteTokens: null,
		},
	});
	expect(updated[0]).toEqual(items[0]);
	expect(
		recordedContextUsage(
			sessionItemsFromUnknown(JSON.parse(JSON.stringify(updated))),
		)?.context?.last.totalTokens,
	).toBe(100);
});
it("keeps the last known context during compaction and clears the compacting state", () => {
	let items: SessionItem[] = [
		{ kind: "userMessage", id: SessionItemId("current"), text: "current" },
	];
	items = applyApiProgress(items, "turn", {
		type: "context",
		compacting: false,
		context: { last: { totalTokens: 100 }, modelContextWindow: 1000 },
	});
	items = applyApiProgress(items, "turn", {
		type: "context",
		compacting: true,
	});
	expect(recordedContextUsage(items)?.compacting).toBe(true);
	items = applyApiProgress(items, "turn", {
		type: "context",
		compacting: false,
	});
	expect(recordedContextUsage(items)?.compacting).toBe(false);
	expect(recordedContextUsage(items)?.context?.last.totalTokens).toBe(100);
});

it("keeps replace on a secret request, so the card can say it replaces a value", () => {
	const items = applyApiProgress([], "turn", {
		type: "tool-result",
		id: "call",
		name: "request_project_secret",
		output: {
			requested: true,
			secrets: [
				{
					name: "CLOUDFLARE_DEPLOY_TOKEN",
					kind: "runtime",
					reason: "Rejected",
					replace: true,
				},
				{ name: "STRIPE_KEY", kind: "runtime", reason: "" },
			],
		},
	});
	expect(items[0]).toMatchObject({
		kind: "secretRequest",
		secrets: [
			{
				name: "CLOUDFLARE_DEPLOY_TOKEN",
				secretKind: "runtime",
				replace: true,
			},
			{ name: "STRIPE_KEY", secretKind: "runtime" },
		],
	});
	const request = items[0];
	const second =
		request?.kind === "secretRequest" && "secrets" in request
			? request.secrets[1]
			: undefined;
	expect(second?.replace).toBeUndefined();
});

describe("an html_preview result", () => {
	it("keeps no picture bytes in the stored item, and the card shows the call it made", () => {
		const called = applyApiProgress([], "turn", {
			type: "tool-call",
			id: "p1",
			name: "html_preview",
			input: { html: "<p>x</p>", mode: "dark" },
		});
		const items = applyApiProgress(called, "turn", {
			type: "tool-result",
			id: "p1",
			name: "html_preview",
			failed: false,
			output: {
				contentHeight: 328,
				base64: "A".repeat(90_000),
				mediaType: "image/png",
			},
		});
		const stored = JSON.stringify(items);
		expect(stored).not.toContain("AAAAAAAA");
		expect(stored).toContain("not stored");
		expect(stored.length).toBeLessThan(2_000);
	});
});

describe("a viewed image's tool result", () => {
	it("keeps only what the image is in the card and the transcript, never its base64", () => {
		const items = applyApiProgress([], "turn", {
			type: "tool-result",
			id: "c1",
			name: "view_image",
			failed: false,
			output: {
				name: "screenshot.png",
				size: 84_000,
				mediaType: "image/png",
				base64: "A".repeat(112_000),
			},
		});
		const output = (items[0] as { output?: string }).output ?? "";
		expect(output).toContain("screenshot.png");
		expect(output).toContain("not stored");
		expect(output).not.toContain("AAAAAAAA");
		expect(output.length).toBeLessThan(400);
	});
});

it("shows a computer use request as its own card, and hides the call", () => {
	const called = applyApiProgress([], "turn", {
		type: "tool-call",
		id: "c1",
		name: "request_computer_use",
		input: { reason: "Reopen the panel" },
	});
	expect(called).toEqual([]);
	const shown = applyApiProgress(called, "turn", {
		type: "tool-result",
		id: "c1",
		name: "request_computer_use",
		output: { requested: true, reason: "Reopen the panel", note: "n" },
	});
	expect(shown).toMatchObject([
		{ kind: "computerUseRequest", reason: "Reopen the panel" },
	]);
	// A refused request stays an ordinary tool call.
	const refused = applyApiProgress([], "turn", {
		type: "tool-result",
		id: "c2",
		name: "request_computer_use",
		output: { requested: false },
	});
	expect(refused.some((i) => i.kind === "computerUseRequest")).toBe(false);
});

describe("the context ring's reading", () => {
	const asked = (id: string, tokens?: number, window: number | null = null) =>
		({
			kind: "userMessage",
			id: SessionItemId(id),
			text: id,
			...(tokens
				? {
						contextUsage: {
							context: {
								last: { totalTokens: tokens },
								modelContextWindow: window,
							},
						},
					}
				: {}),
		}) as SessionItem;

	it("a running turn's reading without a window is sized by the last one the chat reported", () => {
		const items = [asked("a", 40_000, 200_000), asked("b", 50_000)];
		expect(shownContext(undefined, items)).toEqual({
			last: { totalTokens: 50_000 },
			modelContextWindow: 200_000,
		});
	});
	it("keeps the last reading until the turn has one, and its own window once it says so", () => {
		const first = asked("a", 40_000, 200_000);
		expect(shownContext(undefined, [first, asked("b")])).toMatchObject({
			last: { totalTokens: 40_000 },
			modelContextWindow: 200_000,
		});
		expect(
			shownContext(undefined, [first, asked("b", 50_000, 1_000_000)]),
		).toMatchObject({ modelContextWindow: 1_000_000 });
	});
	it("says no window when the chat never reported one", () => {
		expect(shownContext(undefined, [asked("a", 9_000)])).toMatchObject({
			modelContextWindow: null,
		});
		expect(shownContext(undefined, [asked("a")])).toBeUndefined();
	});
});
