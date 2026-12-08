import { describe, expect, it } from "vitest";
import type { CrewRow } from "#/domain/y-squared-crew";
import {
	type LocalThreadSource,
	overlayRow,
	withLocalThreads,
} from "./y-squared-local-deps";
import { ySquaredTools } from "./y-squared-tools";

/**
 * Local-first phase 3 (docs/design/local-first-chats.md, 3.7): a computer's Y²
 * reads its threads from the computer's store. The server's rows for such a
 * chat carry a neutral label and a state only; the tools show the title, the
 * last request and reply, the outcome and the canvases the computer holds.
 */
const NOW = Date.parse("2026-12-03T12:00:00Z");
const NEUTRAL: CrewRow = {
	sessionId: "t1",
	title: "Chat on Het Mac",
	state: "finished",
	waitingOn: null,
	prUrl: null,
	lastReply: null,
	lastRequest: null,
	updatedAt: NOW - 60_000,
	createdAt: 0,
	lastActiveAt: 0,
	workingSince: null,
};

const source: LocalThreadSource = {
	thread: (id) =>
		id === "t1"
			? {
					id,
					title: "Fix the login bug",
					createdAt: NOW - 3_600_000,
					updatedAt: NOW - 30_000,
					lastRequest: "please fix the login redirect",
					lastReply: "Fixed: the redirect keeps the return path.",
				}
			: null,
	outcome: (id) =>
		id === "t1"
			? {
					items: [
						{
							kind: "agentMessage",
							text: "Fixed: the redirect keeps the return path.",
						},
					],
					canvases: [{ title: "Diff", revision: 2 }],
				}
			: null,
	canvas: (id, title) =>
		id === "t1" && title === "Diff"
			? {
					itemId: "c1",
					title: "Diff",
					revision: 2,
					html: "<p>LOCAL-CANVAS</p>",
					latestRevision: 2,
				}
			: null,
};

const serverCrew = {
	list: async () => ({ reconciled: true, rows: [NEUTRAL] }),
	thread: async (id: string) => (id === "t1" ? NEUTRAL : null),
	reconcile: async () => {},
	noteWaiting: async () => {},
};
const base = {
	crew: () => serverCrew as never,
	now: () => NOW,
	list: (async () => [
		{
			id: "y2",
			title: "Y²",
			waitingOn: null,
			workingSince: null,
			updatedAt: null,
			chatRole: "y2",
		},
		{
			// The server's own row: the neutral label.
			id: "t1",
			title: "Chat on Het Mac",
			waitingOn: null,
			workingSince: null,
			updatedAt: null,
		},
	]) as never,
	placeOf: async () =>
		({ place: "device", deviceId: "d1", folder: null }) as never,
	deviceChats: async (_u: string, _d: string, ids: readonly string[]) =>
		new Set(ids),
	isYSquared: async () => false,
	localChats: async () => new Set<string>(),
	metadata: async (_user: string, id: string) =>
		id === "t1"
			? {
					id,
					title: "Chat on Het Mac",
					projectId: "p",
					parentSessionId: null,
					chatRole: null,
				}
			: null,
	outcome: async () => {
		throw new Error(
			"the server must not be asked for a local thread's outcome",
		);
	},
	canvas: async () => {
		throw new Error("the server must not be asked for a local thread's canvas");
	},
};
const run = (
	tools: ReturnType<typeof ySquaredTools>,
	name: string,
	input: unknown = {},
) =>
	(
		tools[name] as {
			execute: (input: unknown, options: unknown) => Promise<string>;
		}
	).execute(input, { toolCallId: "c", messages: [] });
const tools = (deps: object) =>
	ySquaredTools({
		userId: "u",
		projectId: "p",
		selfId: "y2",
		onComputer: true,
		deps: deps as never,
	});

describe("overlayRow", () => {
	it("lays the computer's words over the server's neutral row and keeps the server's state", () => {
		const row = overlayRow(
			{ ...NEUTRAL, state: "working" },
			source.thread("t1"),
		);
		expect(row).toMatchObject({
			title: "Fix the login bug",
			state: "working",
			lastReply: "Fixed: the redirect keeps the return path.",
			lastRequest: "please fix the login redirect",
		});
		expect(overlayRow(NEUTRAL, null)).toBe(NEUTRAL);
	});
});

describe("a computer's Y² over the local store", () => {
	it("without the store it sees only the neutral label", async () => {
		const text = await run(tools(base), "threads");
		expect(text).toContain("Chat on Het Mac");
		expect(text).not.toContain("Fix the login bug");
	});

	it("lists its threads with the titles the computer made", async () => {
		const text = await run(
			tools({ ...base, ...withLocalThreads(base, source) }),
			"threads",
		);
		expect(text).toContain("Fix the login bug");
		expect(text).not.toContain("Chat on Het Mac");
	});

	it("opens a thread with its last request, reply and canvases from the store, never asking the server", async () => {
		const text = await run(
			tools({ ...base, ...withLocalThreads(base, source) }),
			"thread",
			{ id: "t1" },
		);
		expect(text).toContain("Fix the login bug");
		expect(text).toContain("please fix the login redirect");
		expect(text).toContain("Fixed: the redirect keeps the return path.");
		expect(text).toContain("Diff");
	});

	it("reads a canvas from the store", async () => {
		const text = await run(
			tools({ ...base, ...withLocalThreads(base, source) }),
			"read_canvas",
			{ id: "t1", title: "Diff" },
		);
		expect(text).toContain('Canvas "Diff"');
		expect(text).toContain("revision 2");
	});

	it("a thread the computer does not hold keeps the server's row and outcome", async () => {
		const merged = withLocalThreads(
			{ ...base, outcome: async () => ({ items: [], canvases: [] }) },
			source,
		);
		expect(await merged.outcome?.("u", "other")).toEqual({
			items: [],
			canvases: [],
		});
		expect(
			overlayRow({ ...NEUTRAL, sessionId: "other" }, source.thread("other"))
				.title,
		).toBe("Chat on Het Mac");
	});
});

describe("a computer's Y² when the edge holds no crew store", () => {
	it("passes a crew list that answers nothing through instead of reading rows of null", async () => {
		const merged = withLocalThreads(
			{
				crew: () =>
					({
						list: async () => null,
						thread: async () => null,
						reconcile: async () => undefined,
					}) as never,
			},
			source,
		);
		const client = merged.crew?.("k");
		expect(await client?.list()).toBeNull();
		expect(await client?.thread("t1")).toBeNull();
	});
});
