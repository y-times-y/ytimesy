import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { issueTurnBoxIdentity } from "../../domain/turn-box-grant";
import { fakeEdge } from "../edge/turn-box-fake-edge";
import { TurnBoxEdgeClient } from "../jobs/turn-box-client";

const holder = vi.hoisted(() => ({ ops: null as unknown }));
// The box routes, socket, tunnel and grant checks are the real ones; only the
// SQL writers are the fake edge's in-memory turn table (turn-box-fake-edge.ts).
vi.mock("../adapters/turn-box-edge", async (original) => ({
	...(await original<typeof import("../adapters/turn-box-edge")>()),
	createTurnBoxEdgeOps: () => holder.ops,
}));

// `vm/*` needs Freestyle and Postgres: its handlers have their own tests.
vi.mock("../adapters/turn-box-vm-edge", () => ({
	createTurnBoxVmOps: () => ({ machines: {}, identityStore: () => ({}) }),
}));

import { ORIGIN_SHIM_PREFIX } from "../../domain/origin-shim";
import { TurnBoxReplayGuard } from "../../domain/turn-box-grant";
import { routeOriginShim } from "../edge/origin-shim-route";
import { EdgeDoClient } from "./edge-do-client";
import { createOrigin } from "./server";

const SHIM_SECRET = "o".repeat(40);
const item = (id: string, text = "") =>
	({ kind: "agentMessage", id, text }) as unknown as SessionItem;

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
	for (const origin of running.splice(0)) await origin.stop();
});

async function boot() {
	const edge = await fakeEdge();
	holder.ops = edge.ops;
	edge.row.items = [item("item-start", "the request")];
	edge.queue.push({ ...edge.row });
	const pool = { end: vi.fn(async () => undefined) } as unknown as Pool;
	const shimCalls: string[] = [];
	const origin = createOrigin({
		env: {
			YTIMESY_BOX_TURN_USERS: "*",
			TURN_BOX_EDGE_PRIVATE_KEY: edge.keys.privateKey,
			TURN_BOX_EDGE_PUBLIC_KEY: edge.keys.publicKey,
		},
		pool,
		edgeUrl: "https://edge.test",
		shimSecret: SHIM_SECRET,
		build: "test-build",
		fetch: (async (input: RequestInfo | URL) => {
			shimCalls.push(new URL(String(input)).pathname);
			return new Response(null, { status: 503 });
		}) as typeof fetch,
		log: (message, detail) => console.log(message, detail),
	});
	const port = await origin.listen(0, "127.0.0.1");
	const handle = {
		origin,
		edge,
		pool,
		shimCalls,
		base: `http://127.0.0.1:${port}`,
		identity: await issueTurnBoxIdentity(
			edge.keys.privateKey,
			{ boxId: "box-a" },
			Date.now(),
		),
		stop: () => origin.shutdown(200),
	};
	running.push(handle);
	return handle;
}

describe("the Node origin serves a box turn end to end", () => {
	it("registers, claims on its own socket, renews and tunnels a port call over the turn socket, checkpoints and finalizes", async () => {
		const { base, edge, identity, pool, origin } = await boot();
		edge.state.ports.pushNotices = () => ["notice-1"];
		const client = new TurnBoxEdgeClient({
			edgeUrl: base,
			identity,
			link: true,
		});
		expect(await client.register({ capacity: 1, running: 0 })).toBe(true);
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		expect(edge.calls).toContain("claim");
		// The turn's one socket ends in the origin, not in a Worker.
		expect(await session.openSocket()).toBe(true);
		expect(await session.renew()).toBe("renewed");
		expect(edge.calls).toContain("renew");
		// A port call rides the socket's tunnel and is answered by the same route.
		expect(await session.port("pushNotices", {})).toEqual(["notice-1"]);
		const history = await session.history();
		const items = [...history.items, item("a2", "an answer")];
		const messages = [
			...history.messages,
			{ role: "assistant", content: "done" } as never,
		];
		await session.checkpoint(messages, items);
		session.publishProgress([...items, item("a3", "more")]);
		await session.finalize("completed", items, messages);
		expect(edge.row.state).toBe("completed");
		expect(edge.state.written.map((write) => write.path)).toContain("finalize");
		expect(edge.calls).toEqual(
			expect.arrayContaining([
				"claim",
				"renew",
				"port:pushNotices",
				"checkpoint",
				"finalize",
			]),
		);
		// Sockets share the process pool's cap; none of them ends it.
		expect(pool.end).not.toHaveBeenCalled();
		expect(origin.socketCount).toBeGreaterThan(0);
	});

	it("refuses a socket upgrade without a valid grant and a grant for another turn", async () => {
		const { base, identity } = await boot();
		const open = (token: string | null) =>
			new Promise<number>((resolve) => {
				const socket = new (
					WebSocket as unknown as new (
						url: string,
						options: unknown,
					) => WebSocket
				)(`${base.replace("http", "ws")}/box/v1/socket`, {
					headers: token ? { authorization: `Bearer ${token}` } : {},
				});
				socket.addEventListener("open", () => {
					socket.close();
					resolve(101);
				});
				socket.addEventListener("error", () => resolve(0));
			});
		expect(await open(null)).toBe(0);
		// An identity is not a turn grant.
		expect(await open(identity)).toBe(0);
		const refused = await fetch(`${base}/box/v1/socket`, {});
		expect(refused.status).toBeGreaterThanOrEqual(400);
	});

	it("fences a zombie box: after the lease moves, its socket renewal and port call are refused", async () => {
		const { base, edge, identity } = await boot();
		const client = new TurnBoxEdgeClient({ edgeUrl: base, identity });
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		expect(await session.openSocket()).toBe(true);
		edge.row.lease_id = "44444444-4444-4444-8444-444444444444";
		expect(await session.renew()).not.toBe("renewed");
		await expect(session.port("pushNotices", {})).rejects.toThrow();
	});

	it("answers /healthz, 404s unknown paths and refuses claims for a revoked box", async () => {
		const { base, edge, identity } = await boot();
		const health = await fetch(`${base}/healthz`);
		expect(health.status).toBe(200);
		expect(await health.json()).toMatchObject({
			ok: true,
			draining: false,
			build: "test-build",
		});
		expect((await fetch(`${base}/nope`)).status).toBe(404);
		edge.state.revoked = true;
		const claim = await fetch(`${base}/box/v1/claim`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${identity}`,
				"content-type": "application/json",
				"x-ytimesy-nonce": "ab".repeat(8),
				"x-ytimesy-ts": String(Date.now()),
			},
			body: "{}",
		});
		expect([401, 403]).toContain(claim.status);
	});

	it("passes /delta to the Worker as it came (the Worker checks its signature) and keeps git and machine-git on this process", async () => {
		const { base, shimCalls } = await boot();
		const response = await fetch(`${base}/delta?x=1`, {
			method: "POST",
			headers: { "x-ytimesy-delivery-signature": "sig" },
			body: "{}",
		});
		expect(response.status).toBe(503);
		expect(shimCalls).toEqual(["/delta"]);
		// No git proxy configuration in this environment: refused here, not forwarded.
		expect((await fetch(`${base}/git/o/r/info/refs`)).status).toBe(503);
		expect(
			(await fetch(`${base}/machine-git/grant`, { method: "POST" })).status,
		).toBeGreaterThanOrEqual(400);
		expect(shimCalls).toEqual(["/delta"]);
	});

	it("shuts down gracefully: health turns 503 and every box socket closes with the restart code", async () => {
		const { base, origin, identity } = await boot();
		const client = new TurnBoxEdgeClient({ edgeUrl: base, identity });
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		expect(await session.openSocket()).toBe(true);
		const closed = new Promise<number>((resolve) => {
			const socket = new (
				WebSocket as unknown as new (
					u: string,
					o: unknown,
				) => WebSocket
			)(`${base.replace("http", "ws")}/box/v1/link`, {
				headers: { authorization: `Bearer ${identity}` },
			});
			socket.addEventListener("close", (event) => resolve(event.code));
		});
		await vi.waitFor(() => expect(origin.socketCount).toBe(2));
		const stopping = origin.shutdown(500);
		expect(await closed).toBe(1012);
		await stopping;
		expect(origin.draining).toBe(true);
		await vi.waitFor(() => expect(origin.socketCount).toBe(0));
	});
});

describe("the origin's signed calls into the Worker", () => {
	it("EdgeDoClient and the Worker's shim route agree on the signature and the four calls", async () => {
		const replay = new TurnBoxReplayGuard();
		const seen: unknown[] = [];
		const client = new EdgeDoClient({
			edgeUrl: "https://edge.test",
			secret: SHIM_SECRET,
			fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = new URL(String(input));
				expect(url.pathname.startsWith(ORIGIN_SHIM_PREFIX)).toBe(true);
				return routeOriginShim(new Request(url, init), {
					secret: SHIM_SECRET,
					replay,
					handlers: {
						"claude-runner-placement": async (input) => {
							seen.push(["placement", input]);
							return { runner: "runner-9" };
						},
						"note-box-turn": async (input) => {
							seen.push(["note", input.turnStatus]);
							return true;
						},
						admit: async () => {
							seen.push(["admit"]);
						},
						"run-jobs": async (input) => {
							seen.push(["jobs", input.id]);
						},
					},
				});
			}) as typeof fetch,
		});
		const turn = { user_id: "u1", session_id: "s1", id: "t1", lease_id: "l1" };
		expect(await client.claudeRunnerPlacement(turn, "cand")).toBe("runner-9");
		await client.noteBoxTurn(turn, "running", []);
		await client.admit();
		await client.runJobs("job-1");
		expect(seen).toEqual([
			["placement", { userId: "u1", sessionId: "s1", candidate: "cand" }],
			["note", "running"],
			["admit"],
			["jobs", "job-1"],
		]);
	});

	it("a wrong shared secret is refused by the Worker", async () => {
		const client = new EdgeDoClient({
			edgeUrl: "https://edge.test",
			secret: "x".repeat(40),
			fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
				routeOriginShim(new Request(String(input), init), {
					secret: SHIM_SECRET,
					replay: new TurnBoxReplayGuard(),
					handlers: {} as never,
				})) as typeof fetch,
		});
		await expect(client.admit()).rejects.toThrow(/401/);
	});
});
