import { describe, expect, it } from "vitest";
import {
	type BackgroundCommandExit,
	backgroundCommandNoticeMessage,
} from "./background-command";
import { chatEvent } from "./chat-event";
import { chatWakeMessage, chatWakeQueueText } from "./chat-wake";
import { childTaskPublicItems } from "./child-task-activity";
import type { SessionItem } from "./session-item";
import { groupTimelineRows } from "./timeline-activity";

const exit = (
	label: string,
	more: Partial<BackgroundCommandExit> = {},
): BackgroundCommandExit => ({
	id: "claude-1",
	label,
	startedAt: 0,
	endedAt: 240_000,
	exitCode: 0,
	outputPath: "/tmp/one.output",
	lastLines: "all good",
	...more,
});
const wake = (...exits: BackgroundCommandExit[]) =>
	chatEvent({
		text: backgroundCommandNoticeMessage(exits),
		sentBy: "wake",
	});

describe("a background command's end", () => {
	it("is one plain line, with the command, how it ended and its output behind it", () => {
		expect(wake(exit("pnpm test"))).toEqual({
			kind: "command",
			title: "Test suite finished after 4m",
			commands: [
				{
					name: "Test suite",
					outcome: "finished",
					took: "4m",
					command: "pnpm test",
					result: "Exit 0",
					output: "all good",
				},
			],
		});
	});

	it("says when it failed or was interrupted", () => {
		expect(wake(exit("cd app && pnpm build", { exitCode: 1 }))).toMatchObject({
			title: "Build failed after 4m",
			commands: [{ outcome: "failed", result: "Exit 1" }],
		});
		expect(wake(exit("pnpm test", { exitCode: "interrupted" }))).toMatchObject({
			title: "Test suite was interrupted after 4m",
			commands: [{ outcome: "interrupted" }],
		});
	});

	it("says stopped, not failed, when somebody ended it", () => {
		for (const exitCode of [130, 143])
			expect(wake(exit("pnpm test", { exitCode }))).toMatchObject({
				title: "Test suite was stopped after 4m",
				commands: [{ outcome: "stopped", result: `Exit ${exitCode}` }],
			});
		// Its time limit, or the system out of memory: not what anyone asked for.
		expect(
			wake(exit("pnpm test", { exitCode: 143, stopped: "timeout" })),
		).toMatchObject({ commands: [{ outcome: "failed" }] });
		expect(wake(exit("pnpm test", { exitCode: 137 }))).toMatchObject({
			commands: [{ outcome: "failed" }],
		});
	});

	it("never takes a word of a description for a program", () => {
		expect(wake(exit("your two cmux agents"))?.title).toBe(
			"Command finished after 4m",
		);
	});

	it("never shows script pieces as a name", () => {
		for (const script of [
			"R=me/app; for i in $(seq 1 110); do s=$(gh run v…",
			"sleep 45; R=me/app; for i in $(seq 1 100); do o=…",
			"cd /Users/me/app",
			"for i in 1 2; do (echo $i) done",
		])
			expect(wake(exit(script))?.title).toBe("Command finished after 4m");
	});

	it("keeps several apart, with one line for all of them", () => {
		const event = wake(
			exit("pnpm test"),
			exit("pnpm build", { exitCode: 2, lastLines: "" }),
			exit("pnpm lint"),
		);
		expect(event?.title).toBe("3 commands ended, 1 failed");
		expect(event?.kind === "command" && event.commands).toMatchObject([
			{ command: "pnpm test", outcome: "finished" },
			{ command: "pnpm build", outcome: "failed", result: "Exit 2" },
			{ command: "pnpm lint", outcome: "finished" },
		]);
	});

	it("reads old messages without a sender, and never takes a person's words", () => {
		const text = backgroundCommandNoticeMessage([exit("pnpm test")]);
		expect(chatEvent({ text })?.title).toBe("Test suite finished after 4m");
		expect(chatEvent({ text, sentBy: "person" })).toBeNull();
		expect(chatEvent({ text: "Background command, please" })).toBeNull();
	});
});

describe("a wake the chat set for itself", () => {
	const fired = (id: string, seq: number, reason: string) =>
		({
			kind: "userMessage",
			id: `${id}-${seq}`,
			sentBy: "wake",
			text: chatWakeQueueText(
				id,
				seq,
				chatWakeMessage({
					wake: { id, reason, note: null, repeats: true },
					fire: { kind: "time", at: 0, dueAt: 0 },
					events: [],
					moreEvents: 0,
					timezone: "UTC",
				}),
			),
		}) as unknown as SessionItem;
	const lines = (...items: SessionItem[]) =>
		groupTimelineRows(childTaskPublicItems(items), "completed").flatMap(
			(row) =>
				row.kind === "item" && row.item.kind === "notice"
					? [row.item.event?.title ?? ""]
					: [],
		);

	it("shows as one line, and one that repeats quietly keeps only its latest", () => {
		expect(lines(fired("a", 1, "the deploy (prod)"))).toEqual([
			"Woke up: the deploy (prod)",
		]);
		expect(
			lines(
				fired("a", 1, "the deploy"),
				fired("a", 2, "the deploy"),
				fired("b", 1, "the review"),
			),
		).toEqual(["Woke up: the deploy", "Woke up: the review"]);
	});
});

it("an unknown wake still never reads as the person's message", () => {
	expect(
		chatEvent({ text: "The push was approved.\nGo on.", sentBy: "wake" }),
	).toEqual({
		kind: "wake",
		title: "The push was approved.",
		text: "The push was approved.\nGo on.",
	});
});
