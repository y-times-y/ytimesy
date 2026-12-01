import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { issueClaudeCodeGrant } from "#/domain/claude-code-grant";
import type { McpCallResult } from "#/domain/claude-code-mcp";

vi.mock("../adapters/database-scope", () => ({
	withDatabaseScope: (_: string, run: () => unknown) => run(),
}));
let db: PGlite;
vi.mock("../adapters/database", () => ({
	database: () => ({
		query: async (sql: string, values: unknown[] = []) => {
			const result = await db.query(sql, values);
			return { ...result, rowCount: result.affectedRows ?? result.rows.length };
		},
	}),
}));

import {
	CLAUDE_CALL_RETENTION_MS,
	CLAUDE_TOOLS_RETENTION_MS,
	claudeCallReply,
	insertClaudeCall,
	storeClaudeReply,
} from "../adapters/claude-call-store";
import {
	answerRelayedClaudeCodeMcp,
	routeClaudeCodeEdge,
} from "./claude-code-routes";
import {
	CLAUDE_RELAY_RESEND_MS,
	type ClaudeCallBoxSide,
	type ClaudeCallHold,
	claudePumpPollMs,
	claudeReplyPollMs,
	isClaudeRelayBoxMessage,
	pumpClaudeCalls,
	recordClaudeBoxMessage,
	relayClaudeCall,
	relayedClaudeTools,
} from "./claude-relay";
import {
	claudeCallBoxSide,
	claudeCallHold,
	listedClaudeTools,
} from "./claude-relay-postgres";
import type { EdgeExecutorEnvironment } from "./environment";

const ids = {
	turnId: "22222222-2222-4222-8222-222222222222",
	sessionId: "11111111-1111-4111-8111-111111111111",
};
const ID1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const T0 = new Date("2026-11-30T12:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const scope = <T>(run: () => Promise<T>) => run();
const hold = claudeCallHold(scope);
const side = claudeCallBoxSide(scope);

const CALL = {
	name: "read",
	args: { path: "a.ts" },
	invocationId: "toolu_1",
	timeoutMs: 60_000,
	graceMs: 0,
};
const frame = (id: string) => ({ t: "claude-call" as const, id, ...CALL });
const rowCount = async () =>
	(await db.query<{ n: number }>("select count(*)::int n from claude_call"))
		.rows[0]?.n;

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		await readFile(
			"supabase/migrations/20261130040000_claude_call.sql",
			"utf8",
		).then((sql) =>
			// Supabase roles do not exist in PGlite.
			sql.replace(/revoke all[^;]*;/g, ""),
		),
	);
});
afterAll(async () => {
	await db.close();
});
beforeEach(async () => {
	await db.exec("truncate claude_call, claude_call_tools");
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
	vi.restoreAllMocks();
	delete process.env.YTIMESY_CLAUDE_SUBSCRIPTION_ENABLED;
});

describe("a relayed call's row", () => {
	it("is sent, sent again until acked, answered once, and kept by id", async () => {
		await insertClaudeCall(ids, ID1, frame(ID1), T0);
		const take = (force: boolean, at: number) =>
			import("../adapters/claude-call-store").then((m) =>
				m.takeUnsentClaudeCalls(ids, {
					force,
					resendMs: CLAUDE_RELAY_RESEND_MS,
					now: later(at),
				}),
			);
		// A (re)connect sends it at once.
		expect(await take(true, 0)).toEqual([frame(ID1)]);
		// Not again within a few seconds of sending.
		expect(await take(false, 1_000)).toEqual([]);
		// Unacked: sent again.
		expect(await take(false, CLAUDE_RELAY_RESEND_MS)).toEqual([frame(ID1)]);
		// A new socket sends it at once, whatever was sent.
		expect(await take(true, CLAUDE_RELAY_RESEND_MS + 1)).toEqual([frame(ID1)]);
		await side.ack(ids, [ID1]);
		expect(await take(true, 60_000)).toEqual([]);
		// Another turn's box cannot ack or answer it.
		await side.ack({ ...ids, turnId: "other" }, [ID1]);
		await storeClaudeReply({ ...ids, turnId: "other" }, ID1, {
			text: "no",
			isError: false,
		});
		expect(await claudeCallReply(ids, ID1)).toBeNull();
		await side.storeReply(ids, ID1, { text: "1 line", isError: false });
		// The first answer wins: a resent frame changes nothing.
		await side.storeReply(ids, ID1, { text: "again", isError: true });
		expect(await claudeCallReply(ids, ID1)).toEqual({
			text: "1 line",
			isError: false,
		});
		// The same call inserted again (its request retried) keeps the answer.
		await insertClaudeCall(ids, ID1, frame(ID1), later(1));
		expect(await rowCount()).toBe(1);
		expect(await claudeCallReply(ids, ID1)).toMatchObject({ text: "1 line" });
		// Answered: it is not sent again.
		expect(await take(true, 120_000)).toEqual([]);
	});

	it("sends the oldest first and only this turn's calls", async () => {
		await insertClaudeCall(ids, ID2, frame(ID2), T0);
		await insertClaudeCall(ids, ID1, frame(ID1), later(10));
		await insertClaudeCall(
			{ ...ids, turnId: "other" },
			"cccccccc-cccc-4ccc-8ccc-cccccccccccc",
			frame("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
			later(20),
		);
		const taken = await side.take(ids, { force: true, resendMs: 5_000 });
		expect(taken.map((call) => call.id)).toEqual([ID2, ID1]);
	});

	it("keeps an answer that came when its request was gone, for the call asked again", async () => {
		await insertClaudeCall(ids, ID1, frame(ID1), new Date());
		await side.ack(ids, [ID1]);
		// The holding request is gone (a deploy, a closed connection): the box answers anyway.
		await side.storeReply(ids, ID1, { text: "late", isError: false });
		expect(
			await relayClaudeCall(hold, ids, CALL, {
				id: ID1,
				pause: async () => {},
			}),
		).toEqual({ text: "late", isError: false });
		// Taken by the one that asked: the row is done.
		expect(await rowCount()).toBe(0);
	});

	it("drops a call its request gave up on before the box took it, not one the box took", async () => {
		await insertClaudeCall(ids, ID1, frame(ID1), T0);
		await insertClaudeCall(ids, ID2, frame(ID2), T0);
		await side.ack(ids, [ID2]);
		await hold.abandon(ids, ID1);
		await hold.abandon(ids, ID2);
		const left = await db.query<{ id: string }>("select id from claude_call");
		expect(left.rows.map((row) => row.id)).toEqual([ID2]);
	});

	it("deletes rows long past their use when a call is stored, and old tool lists", async () => {
		await insertClaudeCall(ids, ID1, frame(ID1), T0);
		await insertClaudeCall(
			ids,
			ID2,
			frame(ID2),
			later(CLAUDE_CALL_RETENTION_MS + 1),
		);
		const left = await db.query<{ id: string }>("select id from claude_call");
		expect(left.rows.map((row) => row.id)).toEqual([ID2]);
		const { storeClaudeTools } = await import("../adapters/claude-call-store");
		await storeClaudeTools({ ...ids, turnId: "old" }, [{ name: "a" }], T0);
		await storeClaudeTools(
			ids,
			[{ name: "b" }],
			later(CLAUDE_TOOLS_RETENTION_MS + 1),
		);
		const tools = await db.query<{ turn_id: string }>(
			"select turn_id from claude_call_tools",
		);
		expect(tools.rows.map((row) => row.turn_id)).toEqual([ids.turnId]);
	});
});

describe("the Worker holding a call", () => {
	it("returns once the box's reply lands in the row, polling it", async () => {
		const polls: number[] = [];
		let at = 0;
		const result = await relayClaudeCall(hold, ids, CALL, {
			id: ID1,
			now: () => at,
			pause: async (ms) => {
				polls.push(ms);
				at += ms;
				// The box acked, ran the tool, and answered during the third wait.
				if (polls.length === 3) {
					await side.ack(ids, [ID1]);
					await side.storeReply(ids, ID1, {
						text: "done",
						isError: false,
					});
				}
			},
		});
		expect(result).toEqual({ text: "done", isError: false });
		expect(polls).toEqual([250, 250, 250]);
		expect(await rowCount()).toBe(0);
	});

	it("slows its polling for a long tool", () => {
		expect(claudeReplyPollMs(0)).toBe(250);
		expect(claudeReplyPollMs(10_000)).toBe(500);
		expect(claudeReplyPollMs(120_000)).toBe(1_000);
		expect(claudeReplyPollMs(3_600_000)).toBe(2_000);
		expect(claudePumpPollMs(1_000)).toBe(500);
		expect(claudePumpPollMs(10 * 60_000)).toBe(2_000);
	});

	it("gives up past the call's timeout and grace (plus a minute), dropping a call the box never took", async () => {
		let at = 0;
		const result = await relayClaudeCall(
			hold,
			ids,
			{ ...CALL, timeoutMs: 20_000, graceMs: 120_000 },
			{
				id: ID1,
				now: () => at,
				// A fast clock: each wait counts 20 times as long.
				pause: async (ms) => {
					at += ms * 20;
				},
			},
		);
		expect(result.isError).toBe(true);
		expect(result.text).toMatch(/timed out/);
		expect(at).toBeGreaterThanOrEqual(200_000);
		expect(await rowCount()).toBe(0);
	});

	it("keeps a call the box took when it gives up, for the box's late answer to land in", async () => {
		let at = 0;
		const result = await relayClaudeCall(hold, ids, CALL, {
			id: ID1,
			now: () => at,
			pause: async (ms) => {
				if (at === 0) await side.ack(ids, [ID1]);
				at += ms * 20;
			},
		});
		expect(result.text).toMatch(/timed out/);
		expect(await rowCount()).toBe(1);
	});

	it("waits the 60-minute tool timeout plus a minute", async () => {
		let at = 0;
		const result = await relayClaudeCall(
			hold,
			ids,
			{ ...CALL, timeoutMs: 60 * 60_000 },
			{
				id: ID1,
				now: () => at,
				pause: async (ms) => {
					at += ms * 100;
				},
			},
		);
		expect(result.text).toMatch(/timed out/);
		expect(at).toBeGreaterThanOrEqual(61 * 60_000);
	});

	it("tries a failed database read again for the same call, then says its outcome is unknown", async () => {
		const flaky = {
			...hold,
			reply: vi
				.fn()
				.mockRejectedValueOnce(new Error("connection reset"))
				.mockResolvedValueOnce({ text: "ok", isError: false } as McpCallResult),
		};
		expect(
			await relayClaudeCall(flaky, ids, CALL, {
				id: ID1,
				pause: async () => {},
			}),
		).toEqual({ text: "ok", isError: false });
		const down = { ...hold, reply: vi.fn().mockRejectedValue(new Error("x")) };
		const gone = await relayClaudeCall(down, ids, CALL, {
			id: ID1,
			pause: async () => {},
		});
		expect(gone.isError).toBe(true);
		expect(gone.text).toMatch(/outcome is unknown/);
		// 1 try and 4 repeats.
		expect(down.reply).toHaveBeenCalledTimes(5);
	});
});

describe("the box socket's pump", () => {
	it("sends all unacked calls on connect, then again only after the resend time, until closed", async () => {
		await insertClaudeCall(ids, ID1, frame(ID1), new Date());
		const sent: string[] = [];
		let closed = false;
		let ticks = 0;
		const taken: boolean[] = [];
		const watching: ClaudeCallBoxSide = {
			...side,
			take: async (i, options) => {
				taken.push(options.force);
				return side.take(i, options);
			},
		};
		await pumpClaudeCalls(
			watching,
			ids,
			{ send: (data) => sent.push(data) },
			{ closed: () => closed, lastActivityAt: () => 0 },
			{
				now: () => 0,
				pause: async () => {
					if (++ticks === 3) closed = true;
				},
			},
		);
		// First read forces; the call went out once (the next reads are inside the resend time).
		expect(taken).toEqual([true, false, false]);
		expect(sent.map((text) => JSON.parse(text).id)).toEqual([ID1]);
	});

	it("keeps going after a database error and stops after many", async () => {
		const logs: string[] = [];
		let failing = true;
		let closed = false;
		let ticks = 0;
		const sent: string[] = [];
		await pumpClaudeCalls(
			{
				...side,
				take: async () => {
					if (failing) throw new Error("down");
					return [frame(ID1)];
				},
			},
			ids,
			{ send: (data) => sent.push(data) },
			{ closed: () => closed, lastActivityAt: () => 0 },
			{
				log: (message) => logs.push(message),
				pause: async () => {
					if (++ticks === 2) failing = false;
					if (ticks === 4) closed = true;
				},
			},
		);
		expect(logs).toHaveLength(2);
		expect(sent).toHaveLength(2);
		let calls = 0;
		await pumpClaudeCalls(
			{
				...side,
				take: async () => {
					calls++;
					throw new Error("down");
				},
			},
			ids,
			{ send: () => {} },
			{ closed: () => false, lastActivityAt: () => 0 },
			{ pause: async () => {} },
		);
		expect(calls).toBe(21);
	});

	it("records the box's ack, reply and tool list in Postgres", async () => {
		await insertClaudeCall(ids, ID1, frame(ID1), T0);
		const messages = [
			{ t: "claude-tools", seq: 1, definitions: [{ name: "read" }] },
			{ t: "claude-ack", seq: 2, ids: [ID1] },
			{
				t: "claude-reply",
				seq: 3,
				id: ID1,
				reply: { text: "x", isError: false },
			},
		] as const;
		for (const message of messages) {
			expect(isClaudeRelayBoxMessage(message as never)).toBe(true);
			await recordClaudeBoxMessage(side, ids, message as never);
		}
		expect(isClaudeRelayBoxMessage({ t: "renew", seq: 1 })).toBe(false);
		expect(await claudeCallReply(ids, ID1)).toEqual({
			text: "x",
			isError: false,
		});
		const row = await db.query<{ acked_at: Date | null }>(
			"select acked_at from claude_call",
		);
		expect(row.rows[0]?.acked_at).not.toBeNull();
	});
});

describe("the tool list", () => {
	it("round trips from the box to the run's tools/list, per turn", async () => {
		expect(await listedClaudeTools(scope, ids)).toBeNull();
		await side.storeTools(ids, [{ name: "read" }, { name: "bash" }]);
		await side.storeTools(ids, [{ name: "read" }]);
		expect(await listedClaudeTools(scope, ids)).toEqual([{ name: "read" }]);
		expect(
			await listedClaudeTools(scope, { ...ids, turnId: "other" }),
		).toBeNull();
		// Another chat cannot take a turn's list over.
		await side.storeTools({ ...ids, sessionId: "elsewhere" }, [{ name: "x" }]);
		expect(await listedClaudeTools(scope, ids)).toEqual([{ name: "read" }]);
	});

	it("is waited for briefly by the run, and empty when the box never published", async () => {
		let calls = 0;
		const waits: number[] = [];
		const tools = await relayedClaudeTools(
			async () => (++calls < 3 ? null : ([{ name: "read" }] as never)),
			async (ms) => {
				waits.push(ms);
			},
		);
		expect(tools).toEqual([{ name: "read" }]);
		expect(waits).toEqual([1_000, 1_000]);
		expect(
			await relayedClaudeTools(
				async () => null,
				async () => {},
			),
		).toEqual([]);
	});
});

describe("a box turn's MCP request", () => {
	const secret = "s".repeat(40);
	/** A chat binding that fails the test if anything touches it. */
	const chatObjects = () => {
		const touched = vi.fn();
		const namespace = new Proxy(
			{},
			{
				get: (_, property) => {
					touched(String(property));
					throw new Error("The chat's Durable Object was used.");
				},
			},
		);
		return { namespace, touched };
	};
	const mcp = async (message: unknown, token: string) =>
		new Request("https://edge.test/claude-code/mcp", {
			method: "POST",
			headers: { authorization: `Bearer ${token}` },
			body: JSON.stringify(message),
		});

	it("answers tools/list and a tool call from Postgres, never calling the chat's Durable Object", async () => {
		process.env.YTIMESY_CLAUDE_SUBSCRIPTION_ENABLED = "1";
		const { namespace, touched } = chatObjects();
		const env = {
			GIT_PROXY_SECRET: secret,
			HYPERDRIVE: { connectionString: "postgres://x" },
			MODEL_CONVERSATIONS: namespace,
		} as unknown as EdgeExecutorEnvironment;
		const token = await issueClaudeCodeGrant(secret, {
			userId: "u1",
			...ids,
			relay: "box",
		});
		// The box published its tools, and will answer the call when it is sent.
		await side.storeTools(ids, [
			{
				name: "read",
				description: "Read a file",
				inputSchema: { type: "object" },
			},
		]);
		const listed = await routeClaudeCodeEdge(
			await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token),
			env,
		);
		expect(listed.status).toBe(200);
		expect(
			(
				(await listed.json()) as { result: { tools: { name: string }[] } }
			).result.tools.map((tool) => tool.name),
		).toContain("read");

		// The box's socket side: send the call, ack, answer.
		const boxSocket = (async () => {
			for (let i = 0; i < 400; i++) {
				const [call] = await side.take(ids, {
					force: true,
					resendMs: CLAUDE_RELAY_RESEND_MS,
				});
				if (call) {
					await side.ack(ids, [String(call.id)]);
					await side.storeReply(ids, String(call.id), {
						text: "a.ts: 1 line",
						isError: false,
					});
					return call;
				}
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			throw new Error("The call never reached the box's side.");
		})();
		const called = await routeClaudeCodeEdge(
			await mcp(
				{
					jsonrpc: "2.0",
					id: 2,
					method: "tools/call",
					params: { name: "read", arguments: { path: "a.ts" } },
				},
				token,
			),
			env,
		);
		const sentToBox = await boxSocket;
		expect(sentToBox).toMatchObject({ t: "claude-call", name: "read" });
		expect(JSON.stringify(await called.json())).toContain("a.ts: 1 line");
		expect(touched).not.toHaveBeenCalled();
		expect(await rowCount()).toBe(0);
	});

	it("is refused without a box grant for this chat's own turn", async () => {
		process.env.YTIMESY_CLAUDE_SUBSCRIPTION_ENABLED = "1";
		const env = {
			GIT_PROXY_SECRET: secret,
			HYPERDRIVE: { connectionString: "postgres://x" },
			MODEL_CONVERSATIONS: chatObjects().namespace,
		} as unknown as EdgeExecutorEnvironment;
		const response = await routeClaudeCodeEdge(
			await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "forged"),
			env,
		);
		expect(response.status).toBe(401);
	});

	it("answers the run's inbox check through the same rows", async () => {
		const reply = await answerRelayedClaudeCodeMcp(
			new Request("https://edge.test/claude-code/mcp", {
				method: "POST",
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
			}),
			hold as ClaudeCallHold,
			ids,
			async () => [],
		);
		expect(reply.status).toBeLessThan(500);
	});
});
