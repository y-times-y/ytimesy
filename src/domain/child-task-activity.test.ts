import { describe, expect, it } from "vitest";
import { applyApiProgress } from "./api-progress";
import {
	childTaskAnchorId,
	childTaskEventQueueText,
	childTaskPromptId,
	childTaskPublicItems,
	isHiddenWakeStart,
	isInternalChildTaskMessage,
	isWakeTurnStart,
	latestUserRequestText,
	startsVisibleTurn,
	withoutWakeTurnStarts,
} from "./child-task-activity";
import { SessionItemId } from "./ids";
import {
	type SessionItem,
	sessionItemsQueuedWithUser,
	showTurnWorking,
} from "./session-item";
import { settledTurnItems } from "./turn-end";

it("hides internal wakeups and historical forwarded results without hiding ordinary chat", () => {
	const items: SessionItem[] = [
		{
			kind: "userMessage",
			id: SessionItemId("ask"),
			text: "Fix the branch picker",
		},
		{
			kind: "userMessage",
			id: SessionItemId("event"),
			text: childTaskEventQueueText("1"),
		},
		{
			kind: "userMessage",
			id: SessionItemId("native"),
			text: `${childTaskEventQueueText("1")}\nEvidence`,
		},
		{
			kind: "userMessage",
			id: SessionItemId("legacy"),
			text: "Fix branch names finished. Its final summary is below:\n\nEvidence\n\nInspect its evidence and diff before accepting or publishing the result.",
		},
		{
			kind: "agentMessage",
			id: SessionItemId("answer"),
			text: "I reviewed the implementation and its tests.",
		},
	];
	// Each hidden turn start becomes a silent wake notice: no user bubble, but
	// the timeline still sees where the turn before it ended.
	expect(
		childTaskPublicItems(items).map((item) => [item.id, item.kind]),
	).toEqual([
		["ask", "userMessage"],
		["event", "notice"],
		["native", "notice"],
		["legacy", "notice"],
		["answer", "agentMessage"],
	]);
	expect(
		childTaskPublicItems(items)
			.filter(isWakeTurnStart)
			.map((item) => item.id),
	).toEqual(["event", "native", "legacy"]);
	expect(withoutWakeTurnStarts(items).map((item) => item.id)).toEqual([
		"ask",
		"answer",
	]);
	expect(JSON.stringify(childTaskPublicItems(items))).not.toContain(
		"ytimesy-child-event",
	);
});

it("keeps a wake-up turn's timing on its silent start", () => {
	const items = sessionItemsQueuedWithUser([], childTaskEventQueueText("e1"));
	const [start] = childTaskPublicItems(settledTurnItems(items, Date.now()));
	expect(start).toMatchObject({ kind: "notice", wake: true, message: "" });
	expect(start?.kind === "notice" && start.timing?.completedAt).toBeTypeOf(
		"number",
	);
});

it("keeps a child attached to the prompt that started it after a follow-up", () => {
	const items: SessionItem[] = [
		{
			kind: "userMessage",
			id: SessionItemId("first"),
			text: "Fix it",
			timing: { startedAt: 1000 },
		},
		{
			kind: "userMessage",
			id: SessionItemId("followup"),
			text: "Another task",
			timing: { startedAt: 3000 },
		},
	];
	expect(
		childTaskPromptId({ createdAt: new Date(2000).toISOString() }, items),
	).toBe("first");
});

it("anchors historical children to their creation tool without prompt timestamps", () => {
	const items: SessionItem[] = [
		{ kind: "userMessage", id: SessionItemId("first"), text: "Hi" },
		{ kind: "agentMessage", id: SessionItemId("hi"), text: "Hello" },
		{ kind: "userMessage", id: SessionItemId("second"), text: "Fix it" },
		{
			kind: "dynamicToolCall",
			id: SessionItemId("create"),
			tool: "create_task",
			status: "completed",
			output: JSON.stringify({ taskId: "child" }),
		},
		{ kind: "userMessage", id: SessionItemId("third"), text: "Another task" },
	];
	expect(
		childTaskPromptId(
			{ id: "child", createdAt: new Date(2000).toISOString() },
			items,
		),
	).toBe("second");
	expect(
		childTaskAnchorId(
			{ id: "child", createdAt: new Date(2000).toISOString() },
			items,
		),
	).toBe("create");
});

it("does not incorrectly pin untraceable legacy children to the first prompt", () => {
	expect(
		childTaskPromptId({ createdAt: new Date(2000).toISOString() }, [
			{ kind: "userMessage", id: SessionItemId("first"), text: "Hi" },
		]),
	).toBeUndefined();
});

it("anchors every batched child to its launch card rather than another prompt", () => {
	const items: SessionItem[] = [
		{
			kind: "userMessage",
			id: SessionItemId("prompt"),
			text: "Implement the feature",
		},
		{
			kind: "dynamicToolCall",
			id: SessionItemId("batch"),
			tool: "launch_ready_tasks",
			status: "completed",
			output: JSON.stringify({
				tasks: [
					{ id: "first", result: { taskId: "a" } },
					{ id: "second", result: { taskId: "b" } },
				],
			}),
		},
		{
			kind: "userMessage",
			id: SessionItemId("later"),
			text: "Another request",
		},
	];
	for (const id of ["a", "b"]) {
		const task = { id, createdAt: new Date(2000).toISOString() };
		expect(childTaskPromptId(task, items)).toBe("prompt");
		expect(childTaskAnchorId(task, items)).toBe("batch");
	}
});

describe("a quiet wake reply never hides the answer to a person's message", () => {
	const wake = {
		kind: "userMessage",
		id: "w1",
		text: `${childTaskEventQueueText("y2:1")}\nSomething changed.`,
	} as never;
	const person = {
		kind: "userMessage",
		id: "p1",
		text: "which threads?",
	} as never;
	const quiet = {
		kind: "agentMessage",
		id: "a1",
		text: "NOTHING_TO_REPORT",
	} as never;
	it("hides it in a wake turn", () => {
		expect(
			childTaskPublicItems([wake, quiet]).some(
				(item) => item.kind === "agentMessage",
			),
		).toBe(false);
	});
	it("shows it when a person's message is in the turn", () => {
		expect(
			childTaskPublicItems([wake, person, quiet]).some(
				(item) => item.kind === "agentMessage",
			),
		).toBe(true);
		expect(
			childTaskPublicItems([person, quiet]).some(
				(item) => item.kind === "agentMessage",
			),
		).toBe(true);
	});
});

// The owner's report: "NOTHING_TO..." showed in the Super agent's chat while a
// quiet wake's reply was still being written.
describe("a quiet reply never shows while it is written", () => {
	const person: SessionItem = {
		kind: "userMessage",
		id: SessionItemId("p1"),
		text: "Fix the parser",
		sentBy: "person",
	};
	const answer: SessionItem = {
		kind: "agentMessage",
		id: SessionItemId("a1"),
		text: "Started a thread for it.",
	};
	const wake: SessionItem = {
		kind: "userMessage",
		id: SessionItemId("w1"),
		text: `${childTaskEventQueueText("y2:1")}\nSomething changed.`,
	};
	/** What the chat shows of the reply after each piece, on the stored items and on the copy a page holds. */
	function shownWhileWritten(
		before: readonly SessionItem[],
		pieces: readonly string[],
	) {
		const held = childTaskPublicItems(before);
		let written: readonly SessionItem[] = [];
		const shown: (string | null)[] = [];
		const look = () => {
			const [stored, page] = [before, held].map((start) => {
				const reply = childTaskPublicItems([...start, ...written]).at(-1);
				return reply?.kind === "agentMessage" && reply.id !== answer.id
					? reply.text
					: null;
			});
			expect(page).toBe(stored);
			shown.push(stored ?? null);
		};
		for (const text of pieces) {
			written = applyApiProgress(written, "turn", {
				type: "text-delta",
				id: "reply",
				text,
			});
			look();
		}
		written = applyApiProgress(written, "turn", { type: "finish" });
		look();
		return shown;
	}

	it("hides the marker streamed in pieces, also after a person's earlier turn", () => {
		const pieces = ["NO", "THING", "_TO", "_", "REPORT"];
		expect(shownWhileWritten([wake], pieces)).toEqual(Array(6).fill(null));
		expect(shownWhileWritten([person, answer, wake], pieces)).toEqual(
			Array(6).fill(null),
		);
	});

	it("hides a marker cut off before its end", () => {
		expect(
			shownWhileWritten([person, answer, wake], ["NOTHING", "_TO"]),
		).toEqual([null, null, null]);
	});

	it("shows a normal reply that starts with Nothing in full", () => {
		expect(
			shownWhileWritten(
				[person, answer, wake],
				["Nothing", " to report", " on the parser, but the tests fail."],
			).slice(-2),
		).toEqual(
			Array(2).fill("Nothing to report on the parser, but the tests fail."),
		);
		expect(
			shownWhileWritten([person, answer, wake], ["Nothing", "."]).at(-1),
		).toBe("Nothing.");
	});

	it("keeps the working line while the marker is held back", () => {
		const partial = applyApiProgress([], "turn", {
			type: "text-delta",
			id: "reply",
			text: "NOTHING_TO",
		});
		expect(
			showTurnWorking(childTaskPublicItems([wake, ...partial]), "running"),
		).toBe(true);
	});

	it("holds back nothing of an answer to the person", () => {
		expect(shownWhileWritten([person], ["NOTHING", " changed"])).toEqual([
			"NOTHING",
			"NOTHING changed",
			"NOTHING changed",
		]);
	});

	it("holds back the start of the marker when one row is read without its turn, and shows it once finished", () => {
		expect(shownWhileWritten([], ["NOTHING", "_TO"])).toEqual([
			null,
			null,
			"NOTHING_TO",
		]);
	});
});

describe("internal inputs never read as the person's message", () => {
	const wakeBody = [
		"Something changed in this project's threads.",
		"Since your last report:",
		'- "Fix the parser" finished.',
		"Working now:",
		'- "Add tests" is working on its turn (started 4 min ago).',
		"Tidy: nothing else needs you.",
	].join("\n");
	const user = (text: string) => ({
		kind: "userMessage" as const,
		id: "u1" as never,
		text,
	});

	it("recognizes the crew wake body by its own opening, with or without the marker", () => {
		for (const text of [
			wakeBody,
			`⁣ytimesy-child-event:y2:1764000000000\n${wakeBody}`,
			`ytimesy-child-event:y2:1764000000000\n${wakeBody}`,
			"Proactive check-in: no thread changed.\nIf nothing here needs the person, reply NOTHING_TO_REPORT.",
			`This arrived while you were working on your current reply. Fold it into that reply (do not restart, and do not repeat what you already said); if nothing here needs the person, carry on.\n\n${wakeBody}`,
		])
			expect(isInternalChildTaskMessage(text)).toBe(true);
	});

	it("never takes the person's own words for internal ones", () => {
		for (const text of [
			"Something changed in my plan, can you re-check?",
			"something changed in this project's threads?",
			"What did the check-in say?",
			"ytimesy-child-event is the name of a marker",
		])
			expect(isInternalChildTaskMessage(text)).toBe(false);
	});

	it("hides a marker-less wake body in the feed: it becomes a silent wake notice", () => {
		const shown = childTaskPublicItems([user(wakeBody)]);
		expect(shown).toHaveLength(1);
		expect(shown[0]).toMatchObject({ kind: "notice", wake: true, message: "" });
	});

	it("is not the person's latest request, a visible turn start, or a counted page turn", () => {
		expect(latestUserRequestText([user("my question"), user(wakeBody)])).toBe(
			"my question",
		);
		expect(startsVisibleTurn(user(wakeBody))).toBe(false);
		expect(isHiddenWakeStart(user(wakeBody))).toBe(true);
	});
});

// The owner's report: in a chat on this computer a helper's report showed in
// the lead's chat as the person's message ("Agent 5 (researcher) finished:
// ..."); the web shows a helper's report as its finish card only.
describe("a helper's report on this computer is never the person's message", () => {
	const report = "Agent 5 (researcher) finished:\n\nThe audio is in sync.";
	it("a report that wakes the lead is a hidden wake start", () => {
		const items: SessionItem[] = [
			{
				kind: "userMessage",
				id: SessionItemId("ask"),
				text: "Review the audio",
			},
			{
				kind: "agentMessage",
				id: SessionItemId("a1"),
				text: "Started a helper.",
			},
			{ kind: "userMessage", id: SessionItemId("wake"), text: report },
			{ kind: "agentMessage", id: SessionItemId("a2"), text: "It is in sync." },
		];
		expect(isInternalChildTaskMessage(report)).toBe(true);
		expect(isHiddenWakeStart(items[2] as SessionItem)).toBe(true);
		expect(startsVisibleTurn(items[2] as SessionItem)).toBe(false);
		expect(latestUserRequestText(items)).toBe("Review the audio");
		expect(
			childTaskPublicItems(items).some(
				(item) => item.kind === "userMessage" && item.text === report,
			),
		).toBe(false);
	});
	it("a report read in the middle of the lead's turn shows nothing (its finish card does)", () => {
		const items: SessionItem[] = [
			{
				kind: "userMessage",
				id: SessionItemId("ask"),
				text: "Review the audio",
			},
			{ kind: "agentMessage", id: SessionItemId("a1"), text: "Working." },
			{
				kind: "userMessage",
				id: SessionItemId("helper-report:row-1"),
				text: report,
			},
			{ kind: "agentMessage", id: SessionItemId("a2"), text: "Done." },
		];
		expect(childTaskPublicItems(items).map((item) => item.id)).toEqual([
			"ask",
			"a1",
			"a2",
		]);
	});
	it("a person's own words that start alike stay their message", () => {
		expect(isInternalChildTaskMessage("Agent 5 finished the job, thanks")).toBe(
			false,
		);
	});
});
