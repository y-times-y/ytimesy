import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { issueClaudeCodeGrant } from "#/domain/claude-code-grant";
import { issueTurnBoxIdentity } from "../../domain/turn-box-grant";
import { FAKE_TURN, fakeEdge } from "../edge/turn-box-fake-edge";
import { TurnBoxEdgeClient } from "../jobs/turn-box-client";

const holder = vi.hoisted(() => ({ ops: null as unknown }));
let db: PGlite;
// The relay's rows are real SQL in PGlite; the turn table is the fake edge's.
vi.mock("../adapters/database", () => ({
	database: () => ({
		query: async (sql: string, values: unknown[] = []) => {
			const result = await db.query(sql, values);
			return { ...result, rowCount: result.affectedRows ?? result.rows.length };
		},
	}),
}));
vi.mock("../adapters/turn-box-edge", async (original) => ({
	...(await original<typeof import("../adapters/turn-box-edge")>()),
	createTurnBoxEdgeOps: () => holder.ops,
}));
vi.mock("../adapters/turn-box-vm-edge", () => ({
	createTurnBoxVmOps: () => ({ machines: {}, identityStore: () => ({}) }),
}));

import { createOrigin } from "./server";

const SECRET = "s".repeat(40);
const running: { stop: () => Promise<void> }[] = [];

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		(
			await readFile(
				"supabase/migrations/20261130040000_claude_call.sql",
				"utf8",
			)
		).replace(/revoke all[^;]*;/g, ""),
	);
	process.env.YTIMESY_CLAUDE_SUBSCRIPTION_ENABLED = "1";
});
afterAll(async () => {
	delete process.env.YTIMESY_CLAUDE_SUBSCRIPTION_ENABLED;
	await db.close();
});
afterEach(async () => {
	for (const origin of running.splice(0)) await origin.stop();
});

describe("the Claude relay on the origin", () => {
	it("holds a box turn's MCP call in the origin process until the box's socket answers it, with no Worker request", async () => {
		const edge = await fakeEdge();
		holder.ops = edge.ops;
		edge.queue.push({ ...edge.row });
		const toEdge: string[] = [];
		const origin = createOrigin({
			env: {
				YTIMESY_BOX_TURN_USERS: "*",
				TURN_BOX_EDGE_PRIVATE_KEY: edge.keys.privateKey,
				TURN_BOX_EDGE_PUBLIC_KEY: edge.keys.publicKey,
				GIT_PROXY_SECRET: SECRET,
			},
			pool: { end: vi.fn() } as unknown as Pool,
			edgeUrl: "https://edge.test",
			shimSecret: "o".repeat(40),
			fetch: (async (input: RequestInfo | URL) => {
				toEdge.push(String(input));
				return new Response(null, { status: 503 });
			}) as typeof fetch,
			log: () => undefined,
		});
		running.push({ stop: () => origin.shutdown(200) });
		const base = `http://127.0.0.1:${await origin.listen(0, "127.0.0.1")}`;

		const client = new TurnBoxEdgeClient({
			edgeUrl: base,
			identity: await issueTurnBoxIdentity(
				edge.keys.privateKey,
				{ boxId: "box-a" },
				Date.now(),
			),
		});
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		expect(await session.openSocket()).toBe(true);
		const tool = {
			name: "read",
			description: "Read a file",
			inputSchema: { type: "object" },
		};
		session.publishClaudeTools([tool]);
		const calls: string[] = [];
		const stop = session.claudeRelay(async (call) => {
			calls.push(call.name);
			return { text: "a.ts: 1 line", isError: false } as never;
		});

		const token = await issueClaudeCodeGrant(SECRET, {
			userId: FAKE_TURN.user_id,
			sessionId: FAKE_TURN.session_id,
			turnId: FAKE_TURN.id,
			relay: "box",
		});
		const mcp = (message: unknown) =>
			fetch(`${base}/claude-code/mcp`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}` },
				body: JSON.stringify(message),
			});
		await vi.waitFor(async () => {
			const listed = (await (
				await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })
			).json()) as { result?: { tools: { name: string }[] } };
			expect(listed.result?.tools.map((entry) => entry.name)).toContain("read");
		});
		const called = await mcp({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "read", arguments: { path: "a.ts" } },
		});
		expect(called.status).toBe(200);
		expect(JSON.stringify(await called.json())).toContain("a.ts: 1 line");
		expect(calls).toEqual(["read"]);
		// Nothing went to the Worker: the row, the socket and the held request are all here.
		expect(toEdge).toEqual([]);
		stop();

		// A grant for no box turn is refused before anything is held.
		expect(
			(
				await fetch(`${base}/claude-code/mcp`, {
					method: "POST",
					headers: { authorization: "Bearer forged" },
					body: "{}",
				})
			).status,
		).toBe(401);
	});
});
