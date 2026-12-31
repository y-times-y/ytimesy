import { describe, expect, it, vi } from "vitest";
import {
	LOCAL_THREAD_NOTE,
	ySquaredToolDefaultDeps,
	ySquaredTools,
} from "../services/y-squared-tools";

vi.mock("./database", () => ({
	database: () => {
		throw new Error("no database in this test");
	},
}));

import { boxYSquaredToolDeps } from "../jobs/turn-box-ports";
import type { ApiTurn } from "./api-turns";
import { ySquaredPort } from "./turn-box-y-squared-port";

/**
 * The cloud Super agent on a turn server, through the box's side and the
 * edge's. A turn server has no database: whatever the box did not ask the
 * edge for failed there, so every thread read as private and no machine size
 * was ever set.
 */
const Y2 = "11111111-1111-4111-8111-111111111111";
const CLOUD = "33333333-3333-4333-8333-333333333333";
const LAPTOP = "44444444-4444-4444-8444-444444444444";
const ELSEWHERE = "55555555-5555-4555-8555-555555555555";

function chain(options: { edge?: "old" | "down" | "junk" } = {}) {
	const chat = (id: string, title: string) => ({
		id,
		title,
		projectId: id === ELSEWHERE ? "p2" : "p1",
		parentSessionId: null,
		agentRole: null,
		harness: "api",
		turnStatus: "idle",
		listedModelId: "c1:m1",
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
	});
	const chats: Record<string, ReturnType<typeof chat>> = {
		[Y2]: chat(Y2, "Super agent"),
		[CLOUD]: chat(CLOUD, "Fix login"),
		[LAPTOP]: chat(LAPTOP, "On my laptop"),
		[ELSEWHERE]: chat(ELSEWHERE, "Another project"),
	};
	const row = (id: string) => ({
		sessionId: id,
		title: chats[id]?.title,
		state: "finished",
		waitingOn: null,
		prUrl: null,
		lastReply: `REPLY OF ${chats[id]?.title}`,
		lastRequest: `REQUEST OF ${chats[id]?.title}`,
		updatedAt: 1,
		createdAt: 1,
		lastActiveAt: 1,
		workingSince: null,
	});
	const threads = [CLOUD, LAPTOP];
	const asked: { userId: string; projectId: string; ids: string[] }[] = [];
	const sizes: unknown[][] = [];
	const sent: unknown[] = [];
	const requests: string[] = [];
	const turn = { id: "t1", user_id: "u1", session_id: Y2 } as ApiTurn;
	const port = (dep: never, args: unknown[]) =>
		ySquaredPort(turn, dep, JSON.parse(JSON.stringify(args)), {
			run: {
				list: async () => threads.map((id) => ({ ...chats[id] })),
				metadata: async (_u: string, id: string) => chats[id] ?? null,
				outcome: async () => null,
				crew: () => ({
					list: async () => ({ reconciled: true, rows: threads.map(row) }),
					thread: async (id: string) => row(id),
					noteY2Sent: async () => undefined,
				}),
				superAgents: async () => [],
				send: async (...args: unknown[]) => {
					sent.push(args);
					return { turnStatus: "running", delivery: "started" };
				},
				changeMachine: async (
					_machines: unknown,
					thread: { userId: string; id: string },
					size: string,
				) => {
					sizes.push([thread.userId, thread.id, size]);
					return { kind: "grown", memoryGiB: 16 };
				},
			} as never,
			machines: () => ({}) as never,
			owner: (async (_u: string, id: string) => chats[id] ?? null) as never,
			placement: (async () => ({ place: "cloud" })) as never,
			yMode: (async () => ({
				enabled: true,
				ySquaredId: Y2,
				computers: [],
			})) as never,
			// The database's answer (local-devices.sql.test.ts holds the query).
			cloudThreads: async (userId, projectId, ids) => {
				asked.push({ userId, projectId, ids: [...ids] });
				return ids.filter((id) => id === CLOUD);
			},
		});
	const call = async (_op: string, args: { dep: string; args: unknown[] }) => {
		requests.push(args.dep);
		if (args.dep === "cloudThreads") {
			if (options.edge === "old") throw new Error("bad-request");
			if (options.edge === "down") throw new Error("unavailable");
			if (options.edge === "junk") return null;
		}
		return port(args.dep as never, args.args);
	};
	const tools = ySquaredTools({
		userId: "u1",
		projectId: "p1",
		selfId: Y2,
		machines: {} as never,
		modelId: "c1:m1",
		harnessId: "api",
		deps: boxYSquaredToolDeps(call as never),
	});
	const use = (tool: string, input: unknown) =>
		(
			tools[tool] as unknown as {
				execute: (input: unknown, options: unknown) => Promise<unknown>;
			}
		)
			.execute(input, { toolCallId: "c", messages: [] })
			.then((answer) => JSON.stringify(answer));
	return { use, port, asked, sizes, sent, requests };
}

describe("the Super agent on a turn server", () => {
	it("reads a cloud thread, and only the title and state of one on a computer", async () => {
		const c = chain();
		const list = await c.use("threads", {});
		expect(list).toContain("REQUEST OF Fix login");
		expect(list).toContain("On my laptop");
		expect(list).not.toContain("REQUEST OF On my laptop");
		// Every thread of the list in one question.
		expect(c.requests.filter((dep) => dep === "cloudThreads")).toHaveLength(1);

		expect(await c.use("thread", { id: CLOUD })).toContain(
			"REPLY OF Fix login",
		);
		const laptop = await c.use("thread", { id: LAPTOP });
		expect(laptop).toContain(LOCAL_THREAD_NOTE);
		expect(laptop).not.toContain("REPLY OF");
	});

	it.each(["old", "down", "junk"] as const)(
		"treats every thread as private when the edge gives no answer (%s)",
		async (edge) => {
			const c = chain({ edge });
			expect(await c.use("threads", {})).not.toContain("REQUEST OF");
			const read = await c.use("thread", { id: CLOUD });
			expect(read).toContain(LOCAL_THREAD_NOTE);
			expect(read).not.toContain("REPLY OF");
		},
	);

	it("asks only for the turn's own account and project, whatever the box names", async () => {
		const c = chain();
		await c.port("cloudThreads" as never, ["u1", [CLOUD]]);
		expect(c.asked).toEqual([{ userId: "u1", projectId: "p1", ids: [CLOUD] }]);
		await expect(
			c.port("cloudThreads" as never, ["someone-else", [CLOUD]]),
		).rejects.toThrow();
		await expect(
			c.port("cloudThreads" as never, ["u1", "not a list"]),
		).rejects.toThrow();
	});

	it("sets a thread's machine size through the edge, for its own threads only", async () => {
		const c = chain();
		const answer = await c.use("message_thread", {
			id: CLOUD,
			text: "Use a larger machine and run the build.",
			machine: "large",
		});
		expect(c.sizes).toEqual([["u1", CLOUD, "large"]]);
		expect(answer).toContain("Its machine now has 16 GiB of memory");
		for (const args of [
			["u1", ELSEWHERE, "large"],
			["someone-else", CLOUD, "large"],
			["u1", CLOUD, "enormous"],
		])
			for (const dep of ["changeMachine", "setMachineSize"])
				await expect(c.port(dep as never, args)).rejects.toThrow();
		expect(c.sizes).toHaveLength(1);
		// A turn server that has not updated yet takes a yes or no.
		expect(
			await c.port("setMachineSize" as never, ["u1", CLOUD, "large"]),
		).toBe(true);
	});

	it("leaves none of the tools' operations to the database a turn server does not have", () => {
		const box = boxYSquaredToolDeps((async () => null) as never);
		// Read from the clock and the environment.
		const own = ["now", "settledIdleHours"];
		expect(
			Object.keys(ySquaredToolDefaultDeps).filter(
				(name) => !own.includes(name) && !(name in box),
			),
		).toEqual([]);
	});
});
