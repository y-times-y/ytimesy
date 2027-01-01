import { beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { Y_SQUARED_MAX_STARTS_PER_TURN } from "#/domain/y-squared";
import { crewTestDb } from "../edge/crew-test-store";
import type { YSquaredCrewStore } from "../edge/y-squared-crew-pg";
import { type YSquaredToolDeps, ySquaredTools } from "./y-squared-tools";

// Which chats are local for privacy: a test sets `local.ids`.
const local = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("../adapters/local-devices", async (importOriginal) => ({
	...(await importOriginal<typeof import("../adapters/local-devices")>()),
	localChatIds: async (_user: string, ids: readonly string[]) =>
		new Set(ids.filter((id) => local.ids.has(id))),
}));

const run = (
	tools: ReturnType<typeof ySquaredTools>,
	name: string,
	input: unknown,
) =>
	(
		tools[name] as {
			execute: (input: unknown, options: unknown) => Promise<string>;
		}
	).execute(input, { toolCallId: "c", messages: [] });

// The first test database loads PGlite and the migration.
beforeAll(async () => {
	await crewTestDb();
}, 60_000);

async function store() {
	return (await crewTestDb()).store;
}

const NOW = Date.parse("2026-11-12T12:00:00Z");

async function fixture(
	seed: (crew: YSquaredCrewStore) => Promise<void> = async () => {},
) {
	const crew = await store();
	await seed(crew);
	const requests = { list: 0, thread: 0, reconcile: 0 };
	const client = {
		list: async () => {
			requests.list++;
			return await crew.list();
		},
		thread: async (id: string) => {
			requests.thread++;
			return await crew.thread(id);
		},
		reconcile: async (rows: never) => {
			requests.reconcile++;
			await crew.reconcile(rows);
		},
	};
	const list = vi.fn(async () => [
		{
			id: "y2",
			title: "Y²",
			waitingOn: null,
			workingSince: null,
			updatedAt: null,
		},
		{
			id: "t1",
			title: "Verbose flag",
			waitingOn: "question",
			workingSince: null,
			updatedAt: "2026-11-12T11:00:00Z",
		},
		{
			id: "t3",
			title: "New session",
			waitingOn: null,
			workingSince: null,
			updatedAt: null,
			unused: true,
		},
		// Root threads the crew rows below belong to; a crew row of a chat the
		// list leaves out (a helper chat, an archived thread) is not listed.
		...["t2", "t4"].map((id) => ({
			id,
			title: id,
			waitingOn: null,
			workingSince: null,
			updatedAt: null,
		})),
	]);
	const tools = ySquaredTools({
		userId: "u",
		projectId: "p",
		selfId: "y2",
		deps: {
			list: list as never,
			crew: () => client as never,
			now: () => NOW,
			outcome: async () => null,
		},
	});
	return { tools, list, requests };
}

const seeded = async (crew: YSquaredCrewStore) => {
	const base = {
		userId: "u",
		projectId: "p",
		ySquaredId: "y2",
		prUrl: null,
		lastReply: null,
		waitingOn: null,
	};
	await crew.noteThread(
		{
			...base,
			sessionId: "t1",
			title: "Verbose flag",
			state: "waiting",
			waitingOn: "question",
			lastReply: "Should it print to stderr or stdout?",
		},
		NOW - 3_600_000,
	);
	await crew.noteThread(
		{ ...base, sessionId: "t2", title: "Health endpoint", state: "working" },
		NOW - 5 * 60_000,
	);
	await crew.noteThread(
		{
			...base,
			sessionId: "t4",
			title: "Docs",
			state: "finished",
			prUrl: "https://github.com/a/b/pull/8",
			lastReply: "Done.",
		},
		NOW - 60_000,
	);
};

const store0 = async (id: string) => {
	const crew = await store();
	await seeded(crew);
	return await crew.thread(id);
};

describe("ySquaredTools", () => {
	it("threads: needs-you first, one crew request, no sidebar or transcript read", async () => {
		const { tools, list, requests } = await fixture(seeded);
		const text = await run(tools, "threads", {});
		expect(text).not.toContain("Y²");
		expect(text.indexOf("Verbose flag")).toBeLessThan(
			text.indexOf("Health endpoint"),
		);
		expect(text).toContain("needs your answer to a question");
		expect(text).toContain("last reply: Should it print to stderr or stdout?");
		expect(text).toContain("working for 5 min");
		expect(text).toContain("pull request: https://github.com/a/b/pull/8");
		expect(requests).toEqual({ list: 1, thread: 0, reconcile: 0 });
		// One metadata read (which chats are root threads), no transcript.
		expect(list).toHaveBeenCalledTimes(1);
	});

	it("threads: leaves out crew rows of helper chats and archived threads", async () => {
		const crew = await store();
		seeded(crew);
		await crew.noteThread(
			{
				userId: "u",
				projectId: "p",
				ySquaredId: "y2",
				prUrl: null,
				lastReply: null,
				waitingOn: null,
				sessionId: "builder-1",
				title: "Old builder",
				state: "failed",
			},
			NOW - 60_000,
		);
		const client = { list: async () => await crew.list() };
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				// builder-1 is a child chat: the root list does not have it.
				list: (async () => [
					{
						id: "t1",
						title: "Verbose flag",
						waitingOn: null,
						workingSince: null,
						updatedAt: null,
					},
				]) as never,
				crew: () => client as never,
				now: () => NOW,
			},
		});
		const text = await run(tools, "threads", {});
		expect(text).toContain("Verbose flag");
		expect(text).not.toContain("Old builder");
		expect(text).not.toContain("builder-1");
	});

	it("thread: one row in one request; another project's id and Y² are refused", async () => {
		const { tools, requests } = await fixture(seeded);
		const text = await run(tools, "thread", { id: "t1" });
		expect(text).toContain('"Verbose flag" (id t1)');
		expect(text).toContain("Status: it needs your answer to a question");
		expect(text).toContain("Last reply: Should it print to stderr or stdout?");
		expect(requests).toEqual({ list: 0, thread: 1, reconcile: 0 });
		expect(await run(tools, "thread", { id: "elsewhere" })).toBe(
			"No such thread in this project.",
		);
		expect(await run(tools, "thread", { id: "y2" })).toBe(
			"No such thread in this project.",
		);
	});

	it("cold start: fills the crew once from sidebar metadata, then never again", async () => {
		const { tools, list, requests } = await fixture();
		const first = await run(tools, "threads", {});
		expect(first).toContain("Verbose flag");
		expect(first).not.toContain("New session");
		expect(list).toHaveBeenCalledTimes(1);
		expect(requests.reconcile).toBe(1);
		await run(tools, "threads", {});
		// The root list is read each time (to drop helper chats); the crew is filled once.
		expect(list).toHaveBeenCalledTimes(2);
		expect(requests.reconcile).toBe(1);
	});

	it("a crew that answers nothing (no crew store behind the edge) reads sidebar metadata, not a raw TypeError", async () => {
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				list: (async () => [
					{
						id: "t1",
						title: "Verbose flag",
						waitingOn: "question",
						workingSince: null,
						updatedAt: null,
					},
				]) as never,
				// The device's crew client answers null when the edge holds no crew store.
				crew: () =>
					({
						list: async () => null,
						thread: async () => null,
						reconcile: async () => undefined,
					}) as never,
				now: () => NOW,
			},
		});
		const text = await run(tools, "threads", {});
		expect(text).toContain("needs your answer to a question");
		expect(text).not.toContain("Cannot read properties");
	});

	it("a tool that takes a thread id also takes its name as the page shows it (ytimesy-8)", async () => {
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				list: (async () => [
					{
						id: "11111111-1111-4111-8111-111111111111",
						title: "Wait 90s and create delta.txt",
						threadNumber: 8,
						waitingOn: null,
						workingSince: null,
						updatedAt: null,
					},
				]) as never,
				crew: () => null,
				now: () => NOW,
			},
		});
		// The model is told that a name works wherever an id does.
		expect(
			(tools.threads as unknown as { description: string }).description,
		).toContain("ytimesy-8");
		const byName = await run(tools, "thread", { id: "ytimesy-8" });
		expect(byName).toContain("Wait 90s and create delta.txt");
		expect(byName).not.toContain("No such thread");
		expect(await run(tools, "thread", { id: "ytimesy-99" })).toContain(
			"No such thread",
		);
	});

	it("without a crew (local development) it reads sidebar metadata only", async () => {
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				list: (async () => [
					{
						id: "t1",
						title: "Verbose flag",
						waitingOn: "question",
						workingSince: null,
						updatedAt: null,
					},
				]) as never,
				crew: () => null,
				now: () => NOW,
			},
		});
		expect(await run(tools, "threads", {})).toContain(
			"needs your answer to a question",
		);
	});
});

describe("ySquaredTools write tools", () => {
	const chat = (over: Record<string, unknown> = {}) => ({
		id: "t1",
		projectId: "p",
		title: "Verbose flag",
		harness: "api",
		listedModelId: "claude-code/m-thread",
		parentSessionId: null,
		agentRole: null,
		turnStatus: "idle",
		...over,
	});
	function writeFixture(chats: Record<string, unknown>, turn = "idle") {
		const metadata = vi.fn(async (_user: string, id: string) =>
			id in chats ? (chats[id] as never) : null,
		);
		// As the real send answers: a released message behind a running turn is steered.
		const send = vi.fn(
			async (...[, , message]: unknown[]) =>
				({
					turnStatus: turn,
					...((message as { released?: boolean } | undefined)?.released
						? { delivery: "steered" }
						: {}),
				}) as never,
		);
		const stop = vi.fn(async () => ({ turnStatus: "idle" }));
		const list = vi.fn();
		const crew = vi.fn(() => null);
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: "m-y2",
			harnessId: "api",
			turnId: "turn-1",
			deps: {
				metadata: metadata as never,
				send: send as never,
				stop: stop as never,
				list: list as never,
				crew,
			},
		});
		return { tools, metadata, send, stop, list, crew };
	}

	it("refuses another project's thread, Y² itself and subagents for message and stop", async () => {
		const f = writeFixture({
			other: chat({ id: "other", projectId: "q" }),
			y2: chat({ id: "y2" }),
			child: chat({ id: "child", parentSessionId: "t1" }),
		});
		for (const id of ["other", "y2", "child", "missing"]) {
			expect(await run(f.tools, "message_thread", { id, text: "hi" })).toBe(
				"No such thread in this project.",
			);
			expect(await run(f.tools, "stop_thread", { id })).toBe(
				"No such thread in this project.",
			);
		}
		expect(f.send).not.toHaveBeenCalled();
		expect(f.stop).not.toHaveBeenCalled();
		// Y² itself is refused before any database read.
		expect(f.metadata).not.toHaveBeenCalledWith("u", "y2");
	});

	it("start_thread says started when the turn runs and queued when admission holds it", async () => {
		const started = writeFixture({}, "running");
		const text = await run(started.tools, "start_thread", {
			title: "Add health",
			brief: "Add GET /health.",
		});
		expect(text).toMatch(/^Started "Add health"/);
		const [, scope, input] = started.send.mock.calls[0] as unknown as [
			unknown,
			Record<string, unknown>,
			Record<string, unknown>,
		];
		expect(scope).toMatchObject({ projectId: "p", createNew: true });
		expect(scope.sessionId).toBeUndefined();
		expect(input.text).toBe("Add health\n\nAdd GET /health.");
		expect(input.modelId).toBe("m-y2");
		const queued = writeFixture({}, "idle");
		expect(
			await run(queued.tools, "start_thread", { title: "A", brief: "B" }),
		).toContain("Queued");
		expect(
			await run(queued.tools, "start_thread", { title: "A", brief: "B" }),
		).toContain("behind the budget/concurrency limit");
	});

	it("start_thread carries the chosen machine on the new thread's scope, and says so", async () => {
		const f = writeFixture({}, "running");
		const text = await run(f.tools, "start_thread", {
			title: "Run the suite",
			brief: "Run all tests.",
			machine: "large",
		});
		const [, scope] = f.send.mock.calls[0] as unknown as [
			unknown,
			Record<string, unknown>,
		];
		expect(scope).toMatchObject({ createNew: true, machineSize: "large" });
		expect(text).toContain("with a large machine");
		const plain = writeFixture({}, "running");
		await run(plain.tools, "start_thread", { title: "A", brief: "B" });
		const [, plainScope] = plain.send.mock.calls[0] as unknown as [
			unknown,
			Record<string, unknown>,
		];
		expect(plainScope.machineSize).toBeUndefined();
	});

	const machineTools = (
		changeMachine: YSquaredToolDeps["changeMachine"],
		f = writeFixture({ t1: chat() }),
	) => ({
		f,
		tools: ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: "m-y2",
			harnessId: "api",
			turnId: "turn-1",
			deps: {
				metadata: f.metadata as never,
				send: f.send as never,
				stop: f.stop as never,
				list: f.list as never,
				crew: f.crew,
				changeMachine,
			},
		}),
	});

	it("message_thread grows the thread's machine before the message goes in", async () => {
		const order: string[] = [];
		const changeMachine = vi.fn(async () => {
			order.push("grow");
			return { kind: "grown" as const, fromGiB: 8, memoryGiB: 16 };
		});
		const { f, tools } = machineTools(changeMachine);
		f.send.mockImplementationOnce(async () => {
			order.push("send");
			return { turnStatus: "running" } as never;
		});
		const text = await run(tools, "message_thread", {
			id: "t1",
			text: "Now run the full suite.",
			machine: "large",
		});
		expect(changeMachine).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ userId: "u", id: "t1" }),
			"large",
		);
		expect(order).toEqual(["grow", "send"]);
		expect(text).toContain("Its machine now has 16 GiB of memory");
		// Without the parameter nothing changes.
		await run(tools, "message_thread", { id: "t1", text: "More." });
		expect(changeMachine).toHaveBeenCalledTimes(1);
	});

	it.each([
		[{ kind: "cannot-shrink", memoryGiB: 16 }, "cannot shrink"],
		[{ kind: "fixed-size" }, "Start a new thread for a larger one"],
		[{ kind: "refused", reason: "a limit" }, "not changed: a limit"],
	] as const)(
		"says plainly when the machine kept its size (%o), and still sends",
		async (change, said) => {
			const { f, tools } = machineTools(async () => change);
			const text = await run(tools, "message_thread", {
				id: "t1",
				text: "Go.",
				machine: "small",
			});
			expect(f.send).toHaveBeenCalled();
			expect(text).toContain(said);
		},
	);

	it("says neither changed nor unchanged when the change got no answer", async () => {
		const { f, tools } = machineTools(async () => {
			throw new Error("timeout");
		});
		const text = await run(tools, "message_thread", {
			id: "t1",
			text: "Go.",
			machine: "large",
		});
		expect(f.send).toHaveBeenCalled();
		expect(text).toContain("not confirmed that its machine is large");
	});

	it("keys sends by turn and content so a replay does not duplicate", async () => {
		const f = writeFixture({});
		await run(f.tools, "start_thread", { title: "A", brief: "B" });
		await run(f.tools, "start_thread", { title: "A", brief: "B" });
		await run(f.tools, "start_thread", { title: "A", brief: "C" });
		const keys = f.send.mock.calls.map(
			(call) =>
				(call as unknown as [unknown, unknown, { idempotencyKey: string }])[2]
					.idempotencyKey,
		);
		expect(keys[0]).toBe(keys[1]);
		expect(keys[2]).not.toBe(keys[0]);
	});

	it("stops starting after the per-turn guard and never sends the extra", async () => {
		const f = writeFixture({}, "running");
		for (let i = 0; i < Y_SQUARED_MAX_STARTS_PER_TURN; i++)
			expect(
				await run(f.tools, "start_thread", { title: `T${i}`, brief: "b" }),
			).toMatch(/^Started/);
		const extra = await run(f.tools, "start_thread", {
			title: "more",
			brief: "b",
		});
		expect(extra).toMatch(/^Not started: at most 8/);
		expect(f.send).toHaveBeenCalledTimes(Y_SQUARED_MAX_STARTS_PER_TURN);
	});

	it("message_thread queues into a running thread and starts a turn in an idle one", async () => {
		const running = writeFixture({ t1: chat({ turnStatus: "running" }) });
		expect(
			await run(running.tools, "message_thread", {
				id: "t1",
				text: "also",
				mode: "queue",
			}),
		).toContain("QUEUED (not steered)");
		const idle = writeFixture({ t1: chat() }, "running");
		expect(
			await run(idle.tools, "message_thread", { id: "t1", text: "go" }),
		).toContain("its turn started");
		const held = writeFixture({ t1: chat() }, "idle");
		expect(
			await run(held.tools, "message_thread", { id: "t1", text: "go" }),
		).toContain("behind the budget/concurrency limit");
		expect(
			(idle.send.mock.calls[0] as unknown[] | undefined)?.[1],
		).toMatchObject({
			sessionId: "t1",
			projectId: "p",
			createNew: false,
			harnessId: "api",
		});
	});

	it("message_thread does not re-send what the person already told the thread", async () => {
		const crew = await store();
		const note = {
			userId: "u",
			projectId: "p",
			ySquaredId: "y2",
			sessionId: "t1",
			title: "Verbose flag",
			prUrl: null,
			lastReply: null,
			waitingOn: null,
		};
		const said =
			"Add a --verbose flag to the CLI and print debug lines to stderr";
		await crew.noteThread(
			{ ...note, state: "working", lastRequest: said } as never,
			NOW - 120_000,
		);
		const send = vi.fn(
			async () => ({ turnStatus: "running", delivery: "steered" }) as never,
		);
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: "m-y2",
			harnessId: "api",
			turnId: "turn-1",
			deps: {
				metadata: (async () => chat({ turnStatus: "running" })) as never,
				send: send as never,
				list: vi.fn() as never,
				now: () => NOW,
				crew: () =>
					({
						thread: async (id: string) => await crew.thread(id),
						noteY2Sent: async (id: string | null) =>
							await crew.noteY2Sent(id, NOW),
					}) as never,
			},
		});
		const copy = await run(tools, "message_thread", {
			id: "t1",
			text: "Please add a --verbose flag to the CLI, printing debug lines to stderr.",
		});
		expect(copy).toContain("already told this thread");
		const fresh = "The CLI entry is src/cli.ts; run tests with pnpm test";
		expect(
			await run(tools, "message_thread", { id: "t1", text: fresh }),
		).toContain("addsNewInformation=true");
		expect(send).not.toHaveBeenCalled();
		expect(
			await run(tools, "message_thread", {
				id: "t1",
				text: fresh,
				addsNewInformation: true,
				reason: "entry point",
			}),
		).toContain("STEERED");
		expect(send).toHaveBeenCalledTimes(1);
		// Y² has spoken: the person's earlier message no longer blocks.
		expect(
			await run(tools, "message_thread", {
				id: "t1",
				text: "Also run the linter",
				mode: "queue",
			}),
		).toContain("QUEUED (not steered)");
	});

	it("rejects an oversized message in the schema", async () => {
		const f = writeFixture({ t1: chat() });
		const schema = (f.tools.message_thread as { inputSchema: z.ZodType })
			.inputSchema;
		expect(
			schema.safeParse({ id: "t1", text: "x".repeat(8_001) }).success,
		).toBe(false);
		expect(schema.safeParse({ id: "t1", text: "ok" }).success).toBe(true);
	});

	it("stop_thread stops a running thread through the stop path only", async () => {
		const f = writeFixture({ t1: chat({ turnStatus: "running" }) });
		expect(await run(f.tools, "stop_thread", { id: "t1" })).toContain(
			"Stopped",
		);
		expect(f.stop).toHaveBeenCalledTimes(1);
		const idle = writeFixture({ t1: chat() });
		expect(await run(idle.tools, "stop_thread", { id: "t1" })).toContain(
			"is not running",
		);
		expect(idle.stop).not.toHaveBeenCalled();
	});

	it("retry_thread continues only a failed thread, through the send path", async () => {
		const f = writeFixture(
			{ t1: chat({ turnStatus: "failed" }), t2: chat({ id: "t2" }) },
			"running",
		);
		expect(await run(f.tools, "retry_thread", { id: "t1" })).toContain(
			"Retrying",
		);
		expect(f.send).toHaveBeenCalledTimes(1);
		const [, , sent] = f.send.mock.calls[0] as unknown as [
			unknown,
			unknown,
			{ text: string; modelId: string },
		];
		expect(sent.text).toContain("Your last turn failed");
		expect(sent.modelId).toBe("claude-code/m-thread");
		expect(await run(f.tools, "retry_thread", { id: "t2" })).toContain(
			"nothing to retry",
		);
		expect(f.send).toHaveBeenCalledTimes(1);
		expect(await run(f.tools, "retry_thread", { id: "nope" })).toBe(
			"No such thread in this project.",
		);
	});

	it("archive_thread: failed and merged-PR threads go; open PRs, waiting, working and helper chats are refused with a reason", async () => {
		const archive = vi.fn(async () => undefined);
		const prOpen = vi.fn(async (_u: string, _p: string, url: string) =>
			url.endsWith("/1") ? true : url.endsWith("/2") ? false : null,
		);
		const rows: Record<string, unknown> = {
			t1: { waitingOn: "failed", prUrl: null },
			t2: { waitingOn: "question", prUrl: null },
			open: { waitingOn: null, prUrl: "https://github.com/o/r/pull/1" },
			merged: { waitingOn: null, prUrl: "https://github.com/o/r/pull/2" },
			unknown: { waitingOn: null, prUrl: "https://github.com/o/r/pull/3" },
			unpushed: { waitingOn: null, prUrl: null },
			pushing: { waitingOn: null, prUrl: null },
		};
		const chats: Record<string, unknown> = {
			w: chat({ id: "w", turnStatus: "running" }),
			builder: chat({
				id: "builder",
				parentSessionId: "t1",
				agentRole: "writer",
			}),
			other: chat({ id: "other", projectId: "q" }),
			...Object.fromEntries(
				Object.keys(rows).map((id) => [id, chat({ id, turnStatus: "failed" })]),
			),
		};
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				metadata: (async (_u: string, id: string) =>
					chats[id] ?? null) as never,
				crew: (() => ({
					thread: async (id: string) => rows[id] ?? null,
				})) as never,
				archive,
				prOpen,
				threadExtras: (async (_u: string, _p: string, ids: string[]) =>
					ids.map((id) => ({
						id,
						unpushed: id === "unpushed",
						pendingPush: id === "pushing",
					}))) as never,
			},
		});
		const go = (id: string) => run(tools, "archive_thread", { id });
		expect(await go("t1")).toContain("Archived");
		expect(await go("merged")).toContain("Archived");
		expect(archive.mock.calls.map((c) => c[1])).toEqual(["t1", "merged"]);
		expect(await go("open")).toContain("open pull request");
		expect(await go("unknown")).toContain("could not be checked");
		expect(await go("unpushed")).toContain("was not pushed");
		expect(await go("pushing")).toContain("approval");
		expect(await go("t2")).toContain("waiting on the person");
		expect(await go("w")).toContain("is working");
		// A helper chat is explained, never reported as missing.
		expect(await go("builder")).toContain("helper chat");
		expect(await go("builder")).not.toContain("No such thread");
		for (const id of ["other", "nope", "y2"])
			expect(await go(id)).toBe("No such thread in this project.");
		expect(archive).toHaveBeenCalledTimes(2);
	});

	it("reads no sidebar and no crew for any write tool", async () => {
		const f = writeFixture({ t1: chat({ turnStatus: "running" }) });
		await run(f.tools, "start_thread", { title: "A", brief: "B" });
		await run(f.tools, "message_thread", { id: "t1", text: "x" });
		await run(f.tools, "stop_thread", { id: "t1" });
		expect(f.list).not.toHaveBeenCalled();
		// the crew is told of Y²'s own sends (start, message) and read once for the person's message to the thread, never read
		expect(f.crew).toHaveBeenCalledTimes(3);
	});

	it("marks its own sends in the crew before sending, so they are not taken for the person's", async () => {
		const order: string[] = [];
		const noteY2Sent = vi.fn(async (id: string | null) => {
			order.push(`mark:${id}`);
		});
		const f = writeFixture({ t1: chat() });
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: "m-y2",
			harnessId: "api",
			deps: {
				metadata: f.metadata as never,
				send: (async () => {
					order.push("send");
					return { turnStatus: "running" };
				}) as never,
				crew: (() => ({ noteY2Sent })) as never,
			},
		});
		await run(tools, "start_thread", { title: "A", brief: "B" });
		await run(tools, "message_thread", { id: "t1", text: "x" });
		expect(order).toEqual(["mark:null", "send", "mark:t1", "send"]);
	});

	it("message_thread modes: queue (default) waits for the turn's end, steer is released for the next step, interrupt stops first", async () => {
		for (const mode of ["queue"]) {
			const f = writeFixture({ t1: chat({ turnStatus: "running" }) });
			const result = await run(f.tools, "message_thread", {
				id: "t1",
				text: "x",
				mode,
			});
			expect(result).toContain("QUEUED (not steered)");
			expect(result).toContain("only when its current turn ends");
			expect(f.stop).not.toHaveBeenCalled();
			expect(f.send).toHaveBeenCalledTimes(1);
			// not released: it waits for the turn's end (or Send)
			expect(
				(f.send.mock.calls[0] as unknown[] | undefined)?.[2],
			).not.toHaveProperty("released");
		}
		const steer = writeFixture({ t1: chat({ turnStatus: "running" }) });
		const steered = await run(steer.tools, "message_thread", {
			id: "t1",
			text: "use port 4001",
			mode: "steer",
		});
		expect(steered).toContain("STEERED");
		expect(steered).toContain("next step");
		expect(steer.stop).not.toHaveBeenCalled();
		expect(steer.send).toHaveBeenCalledTimes(1);
		// released: the running turn takes it at its next step, with no extra turn
		expect(
			(steer.send.mock.calls[0] as unknown[] | undefined)?.[2],
		).toMatchObject({
			text: "use port 4001",
			released: true,
		});
		// an idle thread: steer behaves like send (it starts a turn)
		const idleSteer = writeFixture({ t1: chat() }, "running");
		expect(
			await run(idleSteer.tools, "message_thread", {
				id: "t1",
				text: "go",
				mode: "steer",
			}),
		).toContain("its turn started");
		expect(
			(idleSteer.send.mock.calls[0] as unknown[] | undefined)?.[2],
		).not.toHaveProperty("released");
		const order: string[] = [];
		const f = writeFixture({ t1: chat({ turnStatus: "running" }) }, "running");
		f.stop.mockImplementation(async () => {
			order.push("stop");
			return { turnStatus: "idle" };
		});
		f.send.mockImplementation((async () => {
			order.push("send");
			return { turnStatus: "running" };
		}) as never);
		const text = await run(f.tools, "message_thread", {
			id: "t1",
			text: "stop that, do this",
			mode: "interrupt",
		});
		expect(order).toEqual(["stop", "send"]);
		expect(text).toContain("INTERRUPTED");
		expect(text).toContain("its new turn started");
		// an idle thread has nothing to interrupt
		const idle = writeFixture({ t1: chat() }, "running");
		await run(idle.tools, "message_thread", {
			id: "t1",
			text: "go",
			mode: "interrupt",
		});
		expect(idle.stop).not.toHaveBeenCalled();
	});

	it("with no mode, a running thread is steered (released, no wait) and the result says so; an idle one is just sent", async () => {
		const f = writeFixture({ t1: chat({ turnStatus: "running" }) });
		const text = await run(f.tools, "message_thread", {
			id: "t1",
			text: "use port 4001",
		});
		expect(text).toContain("STEERED");
		expect(text).toContain("no mode given, so steer");
		expect(text).not.toContain("QUEUED");
		expect((f.send.mock.calls[0] as unknown[] | undefined)?.[2]).toMatchObject({
			released: true,
		});
		const idle = writeFixture({ t1: chat() }, "running");
		expect(
			await run(idle.tools, "message_thread", { id: "t1", text: "go" }),
		).toContain("its turn started");
		expect(
			(idle.send.mock.calls[0] as unknown[] | undefined)?.[2],
		).not.toHaveProperty("released");
	});

	it.each([
		["steered", /^STEERED/],
		["queued", /^QUEUED \(not steered\)/],
		["started", /its turn started/],
		// An older app or edge does not say: never claim a steer.
		[undefined, /^QUEUED \(not steered\)/],
	])(
		"a steer whose send reports %s says exactly that",
		async (delivery, said) => {
			const f = writeFixture({ t1: chat({ turnStatus: "running" }) });
			f.send.mockResolvedValue({ turnStatus: "running", delivery } as never);
			const text = await run(f.tools, "message_thread", {
				id: "t1",
				text: "use port 4001",
				mode: "steer",
			});
			expect(text).toMatch(said);
			if (delivery !== "steered") expect(text).not.toContain("STEERED");
		},
	);

	it("an interrupt whose message waits behind others does not claim its new turn started; a queued one whose turn had ended says it started", async () => {
		const f = writeFixture({ t1: chat({ turnStatus: "running" }) });
		f.send.mockResolvedValue({
			turnStatus: "running",
			delivery: "queued",
		} as never);
		const text = await run(f.tools, "message_thread", {
			id: "t1",
			text: "do this",
			mode: "interrupt",
		});
		expect(text).toContain("INTERRUPTED");
		expect(text).not.toContain("its new turn started");
		f.send.mockResolvedValue({
			turnStatus: "running",
			delivery: "started",
		} as never);
		expect(
			await run(f.tools, "message_thread", {
				id: "t1",
				text: "later",
				mode: "queue",
			}),
		).toContain("its turn started");
	});

	it("the message_thread schema leaves the mode optional (queue is applied in execute) and rejects an unknown one; the description no longer says steer is queue", async () => {
		const f = writeFixture({ t1: chat() });
		const tool = f.tools.message_thread as {
			inputSchema: z.ZodType;
			description: string;
		};
		expect(
			(tool.inputSchema.parse({ id: "t1", text: "x" }) as { mode?: string })
				.mode,
		).toBeUndefined();
		expect(
			tool.inputSchema.safeParse({ id: "t1", text: "x", mode: "now" }).success,
		).toBe(false);
		expect(tool.description).toContain('"interrupt"');
		expect(tool.description).not.toContain("same as");
		expect(tool.description).toContain('"steer" delivers it at the thread');
		expect(tool.description).toContain("10 s late");
		expect(tool.description).toContain("after its next tool call");
	});
});

describe("ySquaredTools: which thread did what, and when", () => {
	const seed = async (crew: YSquaredCrewStore) => {
		const base = {
			userId: "u",
			projectId: "p",
			ySquaredId: "y2",
			prUrl: null,
			lastReply: null,
			waitingOn: null,
		};
		await crew.noteThread(
			{ ...base, sessionId: "t1", title: "Docs", state: "working" },
			NOW - 3 * 86_400_000,
		);
		await crew.noteThread(
			{
				...base,
				sessionId: "t1",
				title: "Docs",
				state: "finished",
				lastReply: "Docs are updated.",
				lastRequest: "Update the README",
			},
			NOW - 3 * 86_400_000 + 60_000,
		);
		await crew.noteThread(
			{
				...base,
				sessionId: "t2",
				title: "Health endpoint",
				state: "finished",
				lastReply: "Added /health.",
				lastRequest: "Add a health endpoint",
			},
			NOW - 2 * 3_600_000,
		);
	};

	it("threads: last active, created, last request and reply; most recently active first; compact", async () => {
		const { tools } = await fixture(seed);
		const text = await run(tools, "threads", {});
		expect(text.indexOf("Health endpoint")).toBeLessThan(
			text.indexOf('"Docs"'),
		);
		expect(text).toContain("last active 2 h ago · created 2026-11-12");
		expect(text).toContain("last active 3 days ago · created 2026-11-09");
		expect(text).toContain("last request: Add a health endpoint");
		expect(text).toContain("last reply: Added /health.");
		for (const block of text.split(/\n(?=- \[)/))
			expect(block.split("\n").length).toBeLessThanOrEqual(6);
	});

	it("thread: shows the same facts for one thread", async () => {
		const { tools } = await fixture(seed);
		const text = await run(tools, "thread", { id: "t2" });
		expect(text).toContain("last active 2 h ago · created 2026-11-12");
		expect(text).toContain("Last request: Add a health endpoint");
		expect(text).toContain("Last reply: Added /health.");
	});

	it("says what is not recorded for a thread seeded from the sidebar", async () => {
		const crew = await fixture();
		// The overview fills the empty crew from the sidebar once.
		await run(crew.tools, "threads", {});
		const text = await run(crew.tools, "thread", { id: "t1" });
		expect(text).toContain("created not recorded");
		expect(text).toContain("last active");
	});

	it("thread: reads the thread's full final reply, its questions and canvases, not the crew's 300 characters", async () => {
		const long = `Audit findings\n${"A finding about licences and secrets. ".repeat(400)}\nVERDICT: safe to open-source after rotating the two keys.`;
		const { tools } = await fixture(seeded);
		const outcome = vi.fn(async () => ({
			items: [
				{
					kind: "agentMessage" as const,
					text: "Working on it.",
					phase: "commentary",
				},
				{ kind: "agentMessage" as const, text: long, phase: "final_answer" },
				{
					kind: "userQuestion" as const,
					questions: [
						{
							question: "Rotate the keys now?",
							options: [{ label: "Yes" }, { label: "Later" }],
						},
					],
				},
			],
			canvases: [{ title: "Audit board", revision: 2 }],
		}));
		const withOutcome = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				crew: () =>
					({
						list: async () => ({ reconciled: true, rows: [] }),
						thread: async () => store0("t4"),
					}) as never,
				now: () => NOW,
				outcome: outcome as never,
			},
		});
		void tools;
		const text = await run(withOutcome, "thread", { id: "t4" });
		expect(outcome).toHaveBeenCalledWith("u", "t4");
		expect(text).toContain("Audit findings");
		expect(text).toContain(
			"VERDICT: safe to open-source after rotating the two keys.",
		);
		expect(text).toContain("characters in the middle omitted");
		expect(text).not.toContain("Working on it.");
		expect(text).toContain("Rotate the keys now? [Yes / Later]");
		expect(text).toContain('"Audit board" (revision 2)');
		expect(text).toContain("Pull request: https://github.com/a/b/pull/8");
	});

	it("thread: still answers from the crew's short reply when the full read fails", async () => {
		const { tools } = await fixture(seeded);
		const failing = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				crew: () =>
					({
						list: async () => ({ reconciled: true, rows: [] }),
						thread: async () => store0("t4"),
					}) as never,
				now: () => NOW,
				outcome: async () => {
					throw new Error("connection timeout");
				},
			},
		});
		void tools;
		expect(await run(failing, "thread", { id: "t4" })).toContain(
			"Last reply: Done.",
		);
	});
});

describe("a thread Y² just started can be found and linked", () => {
	const created = {
		id: "t-new",
		projectId: "p",
		title: "Add health",
		harness: "api",
		listedModelId: "m-y2",
		parentSessionId: null,
		agentRole: null,
		turnStatus: "running",
		createdAt: "2026-11-12T11:59:00Z",
		updatedAt: "2026-11-12T11:59:30Z",
	};
	async function startFixture() {
		const crew = await store();
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: "m-y2",
			harnessId: "api",
			turnId: "turn-1",
			deps: {
				now: () => NOW,
				metadata: (async (_user: string, id: string) =>
					id === created.id ? created : null) as never,
				send: (async () => ({
					turnStatus: "running",
					sessionId: created.id,
				})) as never,
				outcome: (async () => null) as never,
				// The crew has not heard of the new thread yet.
				crew: () =>
					({
						list: async () => await crew.list(),
						thread: async (id: string) => await crew.thread(id),
						reconcile: async () => undefined,
						noteY2Sent: async () => undefined,
					}) as never,
			},
		});
		return { tools };
	}

	it("start_thread names the new thread's id", async () => {
		const { tools } = await startFixture();
		expect(
			await run(tools, "start_thread", {
				title: "Add health",
				brief: "Add GET /health.",
			}),
		).toMatch(/^Started "Add health" \(id t-new\)/);
	});

	it("thread reads a thread the crew has not noted yet from its own row", async () => {
		const { tools } = await startFixture();
		const text = await run(tools, "thread", { id: "t-new" });
		expect(text).toContain('"Add health" (id t-new)');
		expect(text).toContain("Status: working");
		expect(await run(tools, "thread", { id: "nope" })).toBe(
			"No such thread in this project.",
		);
	});
});

describe("a thread on the person's computer is metadata only for Y² (a cloud model)", () => {
	const crewWith = (rows: Record<string, unknown>[]) =>
		({
			list: async () => ({ reconciled: true, rows }),
			thread: async (id: string) => rows.find((row) => row.sessionId === id),
		}) as never;
	const row = {
		sessionId: "t9",
		title: "Port billing",
		state: "finished",
		waitingOn: null,
		prUrl: "https://github.com/a/b/pull/77",
		lastReply: "SECRET-REPLY",
		lastRequest: "SECRET-REQUEST",
		updatedAt: NOW - 60_000,
		createdAt: NOW - 120_000,
		lastActiveAt: NOW - 60_000,
		workingSince: null,
	};
	const build = (outcome = vi.fn(async () => null as never)) => {
		const canvas = vi.fn(async () => null as never);
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				list: (async () => [
					{
						id: "t9",
						title: "Port billing",
						waitingOn: null,
						workingSince: null,
						updatedAt: null,
					},
				]) as never,
				crew: () => crewWith([row]),
				now: () => NOW,
				outcome,
				canvas,
				metadata: (async () => ({
					id: "t9",
					projectId: "p",
					title: "Port billing",
					turnStatus: "idle",
					createdAt: "2026-11-12T11:00:00Z",
					updatedAt: "2026-11-12T11:30:00Z",
				})) as never,
			},
		});
		return { tools, outcome, canvas };
	};

	it("shows the words of a cloud thread but only title and state of a local one", async () => {
		local.ids = new Set();
		const cloud = build();
		expect(await run(cloud.tools, "threads", {})).toContain("SECRET-REPLY");
		local.ids = new Set(["t9"]);
		const hidden = build();
		const listed = await run(hidden.tools, "threads", {});
		expect(listed).toContain("Port billing");
		expect(listed).not.toMatch(/SECRET|pull\/77/);
		const one = await run(hidden.tools, "thread", { id: "t9" });
		expect(one).toContain("Port billing");
		expect(one).toContain("runs on the person's computer");
		expect(one).not.toMatch(/SECRET|pull\/77/);
		// Its outcome (the full reply) is never even read.
		expect(hidden.outcome).not.toHaveBeenCalled();
		local.ids = new Set();
	});

	it("refuses to read a local thread's canvas", async () => {
		local.ids = new Set(["t9"]);
		const { tools, canvas } = build();
		expect(
			await run(tools, "read_canvas", { id: "t9", title: "Plan" }),
		).toContain("runs on the person's computer");
		expect(canvas).not.toHaveBeenCalled();
		local.ids = new Set();
	});

	it("a failed privacy lookup hides the words rather than leak them", async () => {
		local.ids = new Set();
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			deps: {
				list: (async () => [
					{
						id: "t9",
						title: "Port billing",
						waitingOn: null,
						workingSince: null,
						updatedAt: null,
					},
				]) as never,
				crew: () => crewWith([row]),
				now: () => NOW,
				localChats: async () => {
					throw new Error("db down");
				},
			},
		});
		expect(await run(tools, "threads", {})).not.toContain("SECRET");
	});
});
