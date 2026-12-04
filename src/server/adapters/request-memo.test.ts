import { afterEach, describe, expect, it, vi } from "vitest";
import { hasManagedCodexAuth } from "../auth/codex-managed-auth";
import {
	agentSessionMetadataForOwner,
	agentSessionPageForOwner,
} from "./agent-sessions";
import { claudeSubscriptionStatus } from "./claude-subscription";
import { database } from "./database";
import { memorySettings } from "./memory-settings";
import {
	listModelConnections,
	removeModelConnection,
} from "./model-connections";
import { countingPool, countRoundTrips } from "./query-counter.testing";
import { queuedUserMessageItems } from "./queued-user-messages";
import { referralSummary } from "./referral";
import {
	invalidateRequestMemo,
	requestMemo,
	sqlMayWrite,
	withRequestMemo,
} from "./request-memo";
import { enableNeverChosenProjects } from "./y-backfill";

afterEach(() => vi.useRealTimers());

const connectionRow = {
	id: "c1",
	provider: "openai",
	label: "Mine",
	baseUrl: "https://x.test",
	models: [],
	revision: "r1",
};

describe("request memo", () => {
	it("N callers of the connection list in one request read it once", async () => {
		const counter = countingPool(() => [connectionRow]);
		const lists = await countRoundTrips(counter, () =>
			Promise.all([1, 2, 3, 4, 5].map(() => listModelConnections("u1"))),
		);
		expect(counter.count("from model_connection")).toBe(1);
		for (const list of lists) expect(list).toEqual([connectionRow]);
	});

	it("without a request (a job) every call reads", async () => {
		const counter = countingPool(() => [connectionRow]);
		await countRoundTrips(
			counter,
			() =>
				Promise.all([listModelConnections("u1"), listModelConnections("u1")]),
			{ memo: false },
		);
		expect(counter.count("from model_connection")).toBe(2);
	});

	it("other users and other requests never share an answer", async () => {
		const counter = countingPool(() => [connectionRow]);
		await countRoundTrips(counter, () =>
			Promise.all([listModelConnections("u1"), listModelConnections("u2")]),
		);
		expect(counter.count("from model_connection")).toBe(2);
		await countRoundTrips(counter, () => listModelConnections("u1"));
		expect(counter.count("from model_connection")).toBe(3);
	});

	it("a write in the same request makes the next read go to the database", async () => {
		const counter = countingPool(() => [connectionRow]);
		await countRoundTrips(counter, async () => {
			await listModelConnections("u1");
			await listModelConnections("u1");
			await removeModelConnection("u1", "c1");
			await listModelConnections("u1");
			await listModelConnections("u1");
		});
		expect(counter.count("select id,provider")).toBe(2);
	});

	it("a checked-out client (a transaction) empties the memo when taken and released", async () => {
		const counter = countingPool(() => [connectionRow]);
		await countRoundTrips(counter, async () => {
			await listModelConnections("u1");
			const client = await database().connect();
			await listModelConnections("u1");
			client.release();
			await listModelConnections("u1");
		});
		expect(counter.count("select id,provider")).toBe(3);
	});

	it("a read does not empty the memo; a write keyword does", () => {
		expect(sqlMayWrite("select id,updated_at,created_at from t")).toBe(false);
		expect(sqlMayWrite("select 1 from t for share")).toBe(false);
		expect(sqlMayWrite("update t set a=1")).toBe(true);
		expect(
			sqlMayWrite({ text: "with x as (delete from t returning id) select 1" }),
		).toBe(true);
		expect(sqlMayWrite("insert into t values(1)")).toBe(true);
	});

	it("each caller gets its own copy", async () => {
		const counter = countingPool(() => [connectionRow]);
		await countRoundTrips(counter, async () => {
			const first = await listModelConnections("u1");
			first.length = 0;
			const second = await listModelConnections("u1");
			expect(second).toHaveLength(1);
		});
	});

	it("an entry is not served after it is a second old, and a failure is not kept", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		let reads = 0;
		await withRequestMemo(async () => {
			const read = () => requestMemo("k", async () => ++reads);
			expect(await read()).toBe(1);
			expect(await read()).toBe(1);
			vi.setSystemTime(1_500);
			expect(await read()).toBe(2);
			invalidateRequestMemo();
			expect(await read()).toBe(3);
			let failing = 0;
			const flaky = () =>
				requestMemo("f", async () => {
					if (++failing === 1) throw new Error("down");
					return "ok";
				});
			await expect(flaky()).rejects.toThrow("down");
			expect(await flaky()).toBe("ok");
		});
	});

	it("the other repeated reads of a page render share one query each", async () => {
		const counter = countingPool((sql) => {
			if (sql.includes("claude_subscription"))
				return [
					{
						status: "connected",
						message: null,
						limited_until: null,
						connected_at: 1,
						expired: false,
					},
				];
			if (sql.includes("agent_account")) return [{ "?column?": 1 }];
			if (sql.includes("user_memory"))
				return [{ mode: "spec", repo: null, dreamed_through: null }];
			return [];
		});
		await countRoundTrips(counter, () =>
			Promise.all(
				[1, 2, 3].flatMap(() => [
					claudeSubscriptionStatus("u1"),
					hasManagedCodexAuth("u1"),
					memorySettings("u1"),
					queuedUserMessageItems("s1"),
				]),
			),
		);
		expect(counter.count("from claude_subscription")).toBe(1);
		expect(counter.count("from agent_account")).toBe(1);
		expect(counter.count("from user_memory")).toBe(1);
		expect(counter.count("from agent_peer_inbox")).toBe(1);
	});
});

describe("a chat read by several server functions", () => {
	const chatRow = {
		id: "s1",
		user_id: "u1",
		items: [],
		has_older_items: false,
		page_found: true,
	};

	it("its metadata and its page are each read once per request and arguments", async () => {
		const counter = countingPool(() => [chatRow]);
		await countRoundTrips(counter, () =>
			Promise.all([
				agentSessionMetadataForOwner("u1", "s1"),
				agentSessionMetadataForOwner("u1", "s1"),
				agentSessionMetadataForOwner("u1", "s1"),
				agentSessionPageForOwner("u1", "s1", { turns: 4 }),
				agentSessionPageForOwner("u1", "s1", { turns: 4 }),
				// Another page or another user is another read.
				agentSessionPageForOwner("u1", "s1", { turns: 8 }),
				agentSessionPageForOwner("u1", "s1", { turns: 4, beforeId: "i9" }),
				agentSessionPageForOwner("u2", "s1", { turns: 4 }),
			]),
		);
		expect(counter.count("agentSessionMetadataForOwner")).toBe(1);
		expect(counter.count("agentSessionPageForOwner")).toBe(4);
	});
});

describe("round trips of reads that were merged", () => {
	it("the referral summary is two statements, not nine", async () => {
		const counter = countingPool((sql) =>
			sql.includes("from referral_config")
				? [
						{
							enabled: true,
							code: "ABC",
							joined: "0",
							qualified: "0",
							period: [],
							ready: "0",
							own: false,
							turns: "3",
							rewarded: false,
						},
					]
				: sql.includes("referral_prompt")
					? [
							{
								warmup_shown_at: null,
								last_window_key: null,
								dismissed_at: null,
							},
						]
					: [],
		);
		const summary = await countRoundTrips(counter, () => referralSummary("u1"));
		expect(counter.statements).toHaveLength(2);
		expect(summary.code).toBe("ABC");
		expect(summary.completedTurns).toBe(3);
	});

	it("loading the app turns Y on with a read, and writes only when a project waits", async () => {
		const idle = countingPool();
		await enableNeverChosenProjects(idle.pool, "u1");
		expect(idle.statements).toHaveLength(1);
		expect(idle.count(/^\s*update/i)).toBe(0);

		const waiting = countingPool((sql) =>
			/^\s*select/i.test(sql) ? [{ id: "p1" }] : [{ id: "p1" }],
		);
		expect(await enableNeverChosenProjects(waiting.pool, "u1")).toEqual(["p1"]);
		expect(waiting.count(/^\s*update/i)).toBe(1);
	});
});
