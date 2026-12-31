import { describe, expect, it } from "vitest";
import {
	deviceRunnerId,
	issueTurnBoxGrant,
	TURN_BOX_IDENTITY_REFRESH_MS,
	TURN_BOX_IDENTITY_TTL_MS,
	verifyTurnBoxIdentity,
} from "../../domain/turn-box-grant";
import {
	TURN_BOX_CLAIM_RECHECK_MS,
	TURN_BOX_HANDOFF_HISTORY_BYTES,
	TURN_BOX_MAX_HISTORY_BYTES,
	TURN_BOX_PATHS,
} from "../../domain/turn-box-protocol";
import { MACHINE_CANNOT_START_MESSAGE } from "../../domain/turn-interruption";
import {
	FAKE_DEVICE,
	FAKE_ITEMS_FROM,
	FAKE_TURN,
	fakeEdge,
} from "./turn-box-fake-edge";
import {
	forgetLatestBoxVersionForTests,
	turnBoxEdgeConfig,
} from "./turn-box-routes";
import { answerTurnBoxSocketMessage } from "./turn-box-socket";
import { signalTurnQueued } from "./turn-queue-signal";

describe("runner identity renewal", () => {
	it("returns a non-cacheable replacement for the same box only when requested", async () => {
		const edge = await fakeEdge();
		edge.state.now += TURN_BOX_IDENTITY_TTL_MS - TURN_BOX_IDENTITY_REFRESH_MS;
		const body = { capacity: 4, running: 1 };
		const legacy = await post(
			edge,
			TURN_BOX_PATHS.register,
			edge.identity,
			body,
		);
		expect(await legacy.json()).toEqual({ ok: true });
		const renewed = await post(edge, TURN_BOX_PATHS.register, edge.identity, {
			...body,
			refreshIdentity: true,
		});
		expect(renewed.status).toBe(200);
		expect(renewed.headers.get("cache-control")).toBe("no-store");
		const { identity } = await renewed.json();
		const verified = await verifyTurnBoxIdentity(
			edge.keys.publicKey,
			identity,
			edge.state.now,
		);
		expect(verified).toMatchObject({
			boxId: "box-a",
			expiresAt: edge.state.now + TURN_BOX_IDENTITY_TTL_MS,
		});
	});

	it("refuses renewal if the identity expires during registration", async () => {
		const edge = await fakeEdge();
		edge.state.now += TURN_BOX_IDENTITY_TTL_MS - 1;
		edge.ops.register = async () => {
			edge.state.now += 1;
			return true;
		};
		const response = await post(edge, TURN_BOX_PATHS.register, edge.identity, {
			capacity: 1,
			running: 0,
			refreshIdentity: true,
		});
		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthorized" });
	});
});

const grantFor = async (
	edge: Awaited<ReturnType<typeof fakeEdge>>,
	over: Partial<{
		userId: string;
		sessionId: string;
		turnId: string;
		leaseId: string;
		boxId: string;
	}> = {},
) =>
	issueTurnBoxGrant(
		edge.keys.privateKey,
		{
			userId: FAKE_TURN.user_id,
			sessionId: FAKE_TURN.session_id,
			turnId: FAKE_TURN.id,
			leaseId: FAKE_TURN.lease_id,
			boxId: "box-a",
			...over,
		},
		edge.state.now,
	);
const post = (
	edge: Awaited<ReturnType<typeof fakeEdge>>,
	path: string,
	token: string,
	body: unknown = {},
) =>
	edge.fetchEdge(`https://edge.test${path}`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			"content-length": String(JSON.stringify(body).length),
		},
		body: JSON.stringify(body),
	});

type Body = {
	renewed?: boolean;
	grant?: string;
	version?: string;
	messages?: unknown[];
	turn?: { id: string };
};
const asBody = async (response: Response) => (await response.json()) as Body;

/** The turn's own items, as a box writes them: from the item its row names. */
const START = {
	from: FAKE_ITEMS_FROM,
	items: [{ id: FAKE_ITEMS_FROM }],
};

const WRITES: [string, string, unknown][] = [
	["renew", TURN_BOX_PATHS.renew, {}],
	["checkpoint", TURN_BOX_PATHS.checkpoint, { messages: [], ...START }],
	["progress", TURN_BOX_PATHS.progress, START],
	["finalize", TURN_BOX_PATHS.finalize, { state: "completed", ...START }],
	["history", TURN_BOX_PATHS.history, {}],
	["reserve", TURN_BOX_PATHS.reserve, { tokens: 100 }],
	["cancel", TURN_BOX_PATHS.cancel, {}],
];

describe("a revoked device stops a running turn within seconds", () => {
	const deviceGrant = async (edge: Awaited<ReturnType<typeof fakeEdge>>) =>
		grantFor(edge, { boxId: deviceRunnerId(FAKE_DEVICE) });

	it("refuses progress, checkpoint and finalize once the device is revoked, with one database check per window", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const grant = await deviceGrant(edge);
		let checks = 0;
		const active = edge.ops.deviceActive.bind(edge.ops);
		edge.ops.deviceActive = (user, device) => {
			checks++;
			return active(user, device);
		};
		for (let index = 0; index < 5; index++)
			expect(
				(await post(edge, TURN_BOX_PATHS.progress, grant, START)).status,
			).toBe(200);
		// Not one database round trip per progress message.
		expect(checks).toBe(1);
		edge.state.deviceRevoked = true;
		edge.state.now += 6_000;
		for (const [path, body] of [
			[TURN_BOX_PATHS.progress, START],
			[TURN_BOX_PATHS.checkpoint, { messages: [], ...START }],
			[TURN_BOX_PATHS.finalize, { state: "completed", ...START }],
		] as const)
			expect((await post(edge, path, grant, body)).status).toBe(403);
	});

	it("does not look at devices for a box's grant", async () => {
		const edge = await fakeEdge();
		let checks = 0;
		edge.ops.deviceActive = async () => {
			checks++;
			return false;
		};
		const grant = await grantFor(edge);
		expect(
			(await post(edge, TURN_BOX_PATHS.progress, grant, START)).status,
		).toBe(200);
		expect(checks).toBe(0);
	});

	it("closes a device's progress socket once it is revoked", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const attachment = {
			userId: FAKE_TURN.user_id,
			sessionId: FAKE_TURN.session_id,
			turnId: FAKE_TURN.id,
			leaseId: FAKE_TURN.lease_id,
			boxId: deviceRunnerId(FAKE_DEVICE),
		};
		const progress = JSON.stringify({ t: "progress", seq: 1, ...START });
		expect(
			(await answerTurnBoxSocketMessage(attachment, progress, edge.ops)).reply,
		).toEqual([{ t: "ack", seq: 1, ok: true }]);
		edge.state.deviceRevoked = true;
		expect(
			await answerTurnBoxSocketMessage(attachment, progress, edge.ops),
		).toEqual({ reply: [{ t: "lease-lost" }], close: true });
	});
});

describe("turn box edge: lease and user checks", () => {
	for (const [name, path, body] of WRITES) {
		it(`${name} refuses a stale lease and a wrong user, and writes nothing`, async () => {
			const edge = await fakeEdge();
			const stale = await grantFor(edge, {
				leaseId: "44444444-4444-4444-8444-444444444444",
			});
			expect((await post(edge, path, stale, body)).status).toBe(409);
			const stranger = await grantFor(edge, { userId: "user-2" });
			expect((await post(edge, path, stranger, body)).status).toBe(409);
			const otherChat = await grantFor(edge, {
				sessionId: "55555555-5555-4555-8555-555555555555",
			});
			expect((await post(edge, path, otherChat, body)).status).toBe(409);
			expect(
				edge.calls.filter(
					(call) => !["loadOwned", "loadOwnedIdentity"].includes(call),
				),
			).toEqual([]);
			expect((await post(edge, path, "ytbg1.forged.sig", body)).status).toBe(
				401,
			);
			// A grant past its expiry is a forged one.
			const old = await grantFor(edge);
			edge.state.now += 11 * 60 * 1000;
			expect((await post(edge, path, old, body)).status).toBe(401);
		});
	}

	it("a port call and a renewal check the box beside the lease (one round trip), and still answer lease loss first", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		edge.state.ports.harnessVariant = () => ({}) as never;
		const events: string[] = [];
		const slow =
			<T>(name: string, run: () => Promise<T>) =>
			async () => {
				events.push(`start ${name}`);
				await new Promise((resolve) => setTimeout(resolve, 20));
				events.push(`end ${name}`);
				return run();
			};
		const identity = edge.ops.loadOwnedIdentity?.bind(edge.ops);
		const active = edge.ops.boxActive.bind(edge.ops);
		edge.ops.loadOwnedIdentity = (g) =>
			slow("identity", async () => identity?.(g) ?? null)();
		edge.ops.boxActive = (id) => slow("box", () => active(id))();
		for (const [path, body] of [
			[TURN_BOX_PATHS.port, { op: "harnessVariant", args: {} }],
			[TURN_BOX_PATHS.renew, {}],
		] as const) {
			events.length = 0;
			expect((await post(edge, path, grant, body)).status, path).toBe(200);
			expect(events.slice(0, 2).sort(), path).toEqual([
				"start box",
				"start identity",
			]);
		}
		edge.state.revoked = true;
		expect(
			(
				await post(edge, TURN_BOX_PATHS.port, grant, {
					op: "harnessVariant",
					args: {},
				})
			).status,
		).toBe(403);
		const stale = await grantFor(edge, {
			leaseId: "44444444-4444-4444-8444-444444444444",
		});
		expect(
			(
				await post(edge, TURN_BOX_PATHS.port, stale, {
					op: "harnessVariant",
					args: {},
				})
			).status,
		).toBe(409);
	});

	it("a zombie box whose lease was taken over is fenced at the write, even holding a valid grant", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		// Another box took the turn over between the load and the write.
		const loaded = { ...edge.row };
		edge.ops.loadOwned = async () => loaded;
		edge.ops.loadOwnedIdentity = async () => ({
			...loaded,
			messages: [],
			items: [],
		});
		edge.row.lease_id = "66666666-6666-4666-8666-666666666666";
		const response = await post(edge, TURN_BOX_PATHS.checkpoint, grant, {
			messages: [{ role: "user", content: "x" }],
			...START,
		});
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ ok: false, reason: "lease-lost" });
		expect(edge.row.items).toEqual([]);
	});

	it("a stopped turn answers cancelled to writes and cancel-check", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		edge.row.cancel_requested = true;
		const checkpoint = await post(edge, TURN_BOX_PATHS.checkpoint, grant, {
			messages: [],
			...START,
		});
		expect(await checkpoint.json()).toEqual({ ok: false, reason: "cancelled" });
		expect(
			await (await post(edge, TURN_BOX_PATHS.cancel, grant)).json(),
		).toEqual({ cancelRequested: true });
		const renewed = await (
			await post(edge, TURN_BOX_PATHS.renew, grant)
		).json();
		expect(renewed).toMatchObject({ renewed: false, cancelRequested: true });
	});

	it("answers the chat's lock calls from the turn's identity alone, never loading its messages and items (2026-11-24: whole-row reads starved the edge's pool and two turns died on a renewal timeout)", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		// Any port reads the identity too: no port handler uses the turn's
		// messages or items (they take what they write from the call's arguments).
		edge.state.ports.harnessVariant = () => ({}) as never;
		edge.calls.length = 0;
		await post(edge, TURN_BOX_PATHS.port, grant, {
			op: "harnessVariant",
			args: {},
		});
		expect(edge.calls).toContain("loadOwnedIdentity");
		expect(edge.calls).not.toContain("loadOwned");
		// A stale lease is refused as before.
		edge.row.lease_id = "66666666-6666-4666-8666-666666666666";
		expect(
			(
				await post(edge, TURN_BOX_PATHS.port, grant, {
					op: "harnessVariant",
					args: {},
				})
			).status,
		).toBe(409);
	});

	it("reads the turn's identity alone on every endpoint but history (Postgres egress: a renewal every 15 s read the whole row, 2-8 MB, 4.2 GB on 2026-11-23)", async () => {
		const endpoints: [string, string, unknown][] = [
			["renew", TURN_BOX_PATHS.renew, {}],
			["cancel", TURN_BOX_PATHS.cancel, {}],
			["reserve", TURN_BOX_PATHS.reserve, { tokens: 10 }],
			["progress", TURN_BOX_PATHS.progress, START],
			["checkpoint", TURN_BOX_PATHS.checkpoint, { messages: [], ...START }],
		];
		for (const [name, path, body] of endpoints) {
			const edge = await fakeEdge();
			const grant = await grantFor(edge);
			edge.calls.length = 0;
			const response = await post(edge, path, grant, body);
			expect(response.status, name).toBe(200);
			expect(edge.calls, name).toContain("loadOwnedIdentity");
			expect(edge.calls, name).not.toContain("loadOwned");
		}
		const finalizing = await fakeEdge();
		const finalGrant = await grantFor(finalizing);
		finalizing.calls.length = 0;
		await post(finalizing, TURN_BOX_PATHS.finalize, finalGrant, {
			state: "completed",
			...START,
		});
		expect(finalizing.calls).toContain("loadOwnedIdentity");
		expect(finalizing.calls).not.toContain("loadOwned");
		// History reads the identity too: its answer is the turn's own items and
		// messages, read by the history op, never the row (and never the chat).
		const history = await fakeEdge();
		const historyGrant = await grantFor(history);
		history.calls.length = 0;
		await post(history, TURN_BOX_PATHS.history, historyGrant);
		expect(history.calls).toContain("loadOwnedIdentity");
		expect(history.calls).toContain("history");
		expect(history.calls).not.toContain("loadOwned");
	});

	it("a successful write lands, and finalize reports the effective state", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		expect(
			(
				await post(edge, TURN_BOX_PATHS.checkpoint, grant, {
					messages: [{ role: "user", content: "hi" }],
					...START,
				})
			).status,
		).toBe(200);
		expect(edge.row.items).toEqual(START.items);
		const done = await (
			await post(edge, TURN_BOX_PATHS.finalize, grant, {
				state: "completed",
				...START,
			})
		).json();
		expect(done).toEqual({ ok: true, state: "completed" });
		// Finished: the same grant now finds no running turn.
		expect(
			(await post(edge, TURN_BOX_PATHS.progress, grant, START)).status,
		).toBe(409);
	});

	it("tells the owner when a box gave a chat up because its machine cannot start, and for nothing else", async () => {
		const told: string[] = [];
		const finish = async (message: string) => {
			const edge = await fakeEdge();
			Object.assign(edge.deps, {
				machineCannotStart: async (id: string) => {
					told.push(id);
				},
			});
			const grant = await grantFor(edge);
			const items = [
				...START.items,
				{ kind: "error", id: `${edge.row.id}:lost`, message },
			];
			return post(edge, TURN_BOX_PATHS.finalize, grant, {
				state: "failed",
				...START,
				items,
			});
		};
		expect((await finish("Something else.")).status).toBe(200);
		expect(told).toEqual([]);
		expect((await finish(MACHINE_CANNOT_START_MESSAGE)).status).toBe(200);
		expect(told).toHaveLength(1);
		// A box that has not been replaced since the wording changed.
		const earlier =
			"This chat's cloud machine cannot start. We have been told. Your work is saved; try again later, or continue on your computer.";
		expect((await finish(earlier)).status).toBe(200);
		expect(told).toHaveLength(2);
	});

	it("renew refreshes a grant past half its life once, never on replay", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		edge.state.now += 6 * 60 * 1000;
		const first = await asBody(await post(edge, TURN_BOX_PATHS.renew, grant));
		expect(first.renewed).toBe(true);
		expect(first.grant).toMatch(/^ytbg1\./);
		const replayed = await asBody(
			await post(edge, TURN_BOX_PATHS.renew, grant),
		);
		expect(replayed.renewed).toBe(true);
		expect(replayed.grant).toBeUndefined();
	});

	it("history is versioned, compressed and bounded", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		edge.row.messages = [{ role: "user", content: "hello" }] as never;
		const response = await post(edge, TURN_BOX_PATHS.history, grant);
		expect(response.headers.get("x-was-gzip")).toBe("1");
		const body = await asBody(response);
		expect(body.messages).toHaveLength(1);
		const cached = await (
			await post(edge, TURN_BOX_PATHS.history, grant, { version: body.version })
		).json();
		expect(cached).toEqual({ notModified: true, version: body.version });
		edge.row.messages = [
			{ role: "user", content: "x".repeat(TURN_BOX_MAX_HISTORY_BYTES + 1) },
		] as never;
		expect((await post(edge, TURN_BOX_PATHS.history, grant)).status).toBe(413);
	});

	it("reserve passes a refusal through as 429", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		edge.state.reserveOk = false;
		const response = await post(edge, TURN_BOX_PATHS.reserve, grant, {
			tokens: 5,
		});
		expect(response.status).toBe(429);
	});

	it("is off without users, and 503 without keys", () => {
		expect(turnBoxEdgeConfig({}, "")).toEqual({ status: 404 });
		expect(turnBoxEdgeConfig({}, "user-1")).toEqual({ status: 503 });
		expect(
			turnBoxEdgeConfig(
				{
					TURN_BOX_EDGE_PRIVATE_KEY: "k".repeat(44),
					TURN_BOX_EDGE_PUBLIC_KEY: "p".repeat(44),
				},
				"user-1",
			).status,
		).toBe(200);
	});
});

describe("turn box edge: claim and identity", () => {
	const claim = (
		edge: Awaited<ReturnType<typeof fakeEdge>>,
		nonce = "abcdef0123456789",
		token?: string,
	) =>
		edge.fetchEdge("https://edge.test/box/v1/claim", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token ?? edge.identity}`,
				"x-ytimesy-nonce": nonce,
				"x-ytimesy-ts": String(edge.state.now),
			},
			body: "{}",
		});

	it("hands a queued turn and its grant to an authenticated box, once per nonce", async () => {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row });
		const response = await claim(edge);
		expect(response.status).toBe(200);
		const body = await asBody(response);
		expect(body.turn?.id).toBe(FAKE_TURN.id);
		expect(body.grant).toMatch(/^ytbg1\./);
		expect(JSON.stringify(body)).not.toMatch(/sk-real|postgres/);
		expect((await claim(edge)).status).toBe(401);
		expect((await claim(edge, "0123456789abcdef")).status).toBe(204);
	});

	it("holds an empty claim open as a long poll: a turn queued during the wait is handed over, an empty wait answers 204", async () => {
		const longPoll = (
			edge: Awaited<ReturnType<typeof fakeEdge>>,
			nonce: string,
		) =>
			edge.fetchEdge("https://edge.test/box/v1/claim", {
				method: "POST",
				headers: {
					authorization: `Bearer ${edge.identity}`,
					"x-ytimesy-nonce": nonce,
					"x-ytimesy-ts": String(edge.state.now),
				},
				body: JSON.stringify({ waitMs: 20_000 }),
			});
		const edge = await fakeEdge();
		let pauses = 0;
		(edge.deps as { sleep?: unknown }).sleep = async () => {
			pauses += 1;
			// A turn is queued while the box's claim waits.
			if (pauses === 3) edge.queue.push({ ...edge.row });
		};
		const found = await longPoll(edge, "1111111111111111");
		expect(found.status).toBe(200);
		expect((await asBody(found)).turn?.id).toBe(FAKE_TURN.id);
		expect(pauses).toBe(3);
		// Nothing queued: it looks every recheck interval for the 20 s, then answers 204.
		pauses = 0;
		(edge.deps as { sleep?: unknown }).sleep = async () => {
			pauses += 1;
		};
		expect((await longPoll(edge, "2222222222222222")).status).toBe(204);
		expect(pauses).toBe(Math.floor(20_000 / TURN_BOX_CLAIM_RECHECK_MS));
	});

	it("a long-polled claim answers when a turn is queued in this process, not at its next look", async () => {
		const edge = await fakeEdge();
		// The fake edge's instant sleep is removed: the route's own wait runs.
		(edge.deps as { sleep?: unknown }).sleep = undefined;
		const started = Date.now();
		setTimeout(() => {
			edge.queue.push({ ...edge.row });
			signalTurnQueued();
		}, 30);
		const found = await edge.fetchEdge("https://edge.test/box/v1/claim", {
			method: "POST",
			headers: {
				authorization: `Bearer ${edge.identity}`,
				"x-ytimesy-nonce": "5555555555555555",
				"x-ytimesy-ts": String(edge.state.now),
			},
			body: JSON.stringify({ waitMs: 20_000 }),
		});
		expect(found.status).toBe(200);
		expect((await asBody(found)).turn?.id).toBe(FAKE_TURN.id);
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	it("refuses a forged identity, a stale timestamp and a revoked box", async () => {
		const edge = await fakeEdge();
		expect((await claim(edge, "aaaaaaaaaaaaaaaa", "ytbi1.x.y")).status).toBe(
			401,
		);
		// A grant is not an identity.
		expect(
			(await claim(edge, "bbbbbbbbbbbbbbbb", await grantFor(edge))).status,
		).toBe(401);
		const late = await edge.fetchEdge("https://edge.test/box/v1/claim", {
			method: "POST",
			headers: {
				authorization: `Bearer ${edge.identity}`,
				"x-ytimesy-nonce": "cccccccccccccccc",
				"x-ytimesy-ts": String(edge.state.now - 5 * 60_000),
			},
			body: "{}",
		});
		expect(late.status).toBe(401);
		edge.state.revoked = true;
		expect((await claim(edge, "dddddddddddddddd")).status).toBe(403);
		const register = await edge.fetchEdge("https://edge.test/box/v1/register", {
			method: "POST",
			headers: { authorization: `Bearer ${edge.identity}` },
			body: JSON.stringify({ capacity: 2, running: 0 }),
		});
		expect(register.status).toBe(403);
	});

	it("tells a registering box which program is published, so an old one upgrades itself", async () => {
		forgetLatestBoxVersionForTests();
		const edge = await fakeEdge({
			bundle: async () => ({
				url: "https://r2.test/turn-box/b.mjs.gz?sig",
				sha256: "b".repeat(64),
				version: "b-version",
			}),
		});
		const response = await post(edge, TURN_BOX_PATHS.register, edge.identity, {
			capacity: 1,
			running: 0,
			version: "a-version",
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			ok: true,
			latestVersion: "b-version",
		});
		forgetLatestBoxVersionForTests();
	});

	it("approves a restart for one old box at a time, and says nothing when it cannot tell", async () => {
		forgetLatestBoxVersionForTests();
		const edge = await fakeEdge({
			bundle: async () => ({
				url: "https://r2.test/turn-box/b.mjs.gz?sig",
				sha256: "b".repeat(64),
				version: "b-version",
			}),
		});
		const register = async (version: string) =>
			(await (
				await post(edge, TURN_BOX_PATHS.register, edge.identity, {
					capacity: 1,
					running: 0,
					version,
				})
			).json()) as Record<string, unknown>;
		edge.state.restartApproved = false;
		expect(await register("a-version")).toMatchObject({
			restartApproved: false,
		});
		edge.state.restartApproved = true;
		expect(await register("a-version")).toMatchObject({
			restartApproved: true,
		});
		// A box already on the published program is not asked to restart.
		expect(await register("b-version")).not.toHaveProperty("restartApproved");
		// No answer: the field is left out and the box restarts as before.
		edge.state.restartApproved = undefined;
		expect(await register("a-version")).not.toHaveProperty("restartApproved");
		forgetLatestBoxVersionForTests();
	});

	it("serves the box program to a live identity only", async () => {
		const bundle = {
			url: "https://r2.test/turn-box/a.mjs.gz?sig",
			sha256: "a".repeat(64),
			version: "a",
		};
		const edge = await fakeEdge({ bundle: async () => bundle });
		const url = "https://edge.test/box/v1/bundle";
		const get = (token: string | null) =>
			edge.fetchEdge(url, {
				headers: token ? { authorization: `Bearer ${token}` } : {},
			});
		expect((await get(null)).status).toBe(401);
		// A grant is not an identity.
		expect((await get(await grantFor(edge))).status).toBe(401);
		const served = await get(edge.identity);
		expect(served.status).toBe(200);
		expect(await served.json()).toEqual(bundle);
		expect(
			(await edge.fetchEdge(url, { method: "POST", headers: {} })).status,
		).toBe(405);
		edge.state.revoked = true;
		expect((await get(edge.identity)).status).toBe(403);
		const none = await fakeEdge();
		expect(
			(
				await none.fetchEdge(url, {
					headers: { authorization: `Bearer ${none.identity}` },
				})
			).status,
		).toBe(404);
	});

	it("releases a claimed turn of a user not enabled for boxes", async () => {
		const edge = await fakeEdge({ users: "someone-else" });
		edge.queue.push({ ...edge.row });
		expect((await claim(edge)).status).toBe(204);
		expect(edge.calls).toContain("release");
	});

	it("tells the chat's object a claimed turn started (Y² hears box turns)", async () => {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row });
		expect((await claim(edge)).status).toBe(200);
		expect(edge.calls).toContain("noteStarted");
	});

	it("does not tell it of a turn handed back to the object (the object's loop does)", async () => {
		const edge = await fakeEdge();
		edge.row.messages = [
			{ role: "user", content: "x".repeat(TURN_BOX_HANDOFF_HISTORY_BYTES) },
		];
		edge.queue.push({ ...edge.row });
		await claim(edge);
		expect(edge.calls).not.toContain("noteStarted");
	});

	it("hands a turn with a history too long for a box to its chat's object", async () => {
		const edge = await fakeEdge();
		edge.row.messages = [
			{ role: "user", content: "x".repeat(TURN_BOX_HANDOFF_HISTORY_BYTES) },
		];
		edge.queue.push({ ...edge.row });
		expect((await claim(edge)).status).toBe(204);
		expect(edge.calls).toContain("handToObject");
	});

	it("hands a turn over on the size the database counted, without any history in the claim", async () => {
		const edge = await fakeEdge();
		edge.queue.push({
			...edge.row,
			messages: [],
			items: [],
			history_bytes: TURN_BOX_HANDOFF_HISTORY_BYTES + 1,
		});
		expect((await claim(edge)).status).toBe(204);
		expect(edge.calls).toContain("handToObject");
		expect(edge.calls).not.toContain("noteStarted");
	});

	it("keeps a turn on the box when the counted history fits", async () => {
		const edge = await fakeEdge();
		edge.queue.push({
			...edge.row,
			messages: [],
			items: [],
			history_bytes: TURN_BOX_HANDOFF_HISTORY_BYTES,
		});
		expect((await claim(edge)).status).toBe(200);
		expect(edge.calls).not.toContain("handToObject");
	});

	it("revoking a box stops its renewals and model requests", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		edge.state.revoked = true;
		expect((await post(edge, TURN_BOX_PATHS.renew, grant)).status).toBe(403);
		const model = await post(
			edge,
			`${TURN_BOX_PATHS.model}/chat/completions`,
			grant,
			{ model: "m" },
		);
		expect(model.status).toBe(403);
	});

	it("serves the model proxy for API-key connections only", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		const okResponse = await post(
			edge,
			`${TURN_BOX_PATHS.model}/chat/completions`,
			grant,
			{ model: "m" },
		);
		expect(okResponse.status).toBe(200);
		edge.row.connection_kind = "subscription";
		expect(
			(await post(edge, `${TURN_BOX_PATHS.model}/chat/completions`, grant, {}))
				.status,
		).toBe(403);
	});

	it("only upgrades socket requests, and forwards verified grants", async () => {
		const edge = await fakeEdge();
		const grant = await grantFor(edge);
		expect((await post(edge, TURN_BOX_PATHS.socket, grant)).status).toBe(426);
		const upgrade = await edge.fetchEdge(
			`https://edge.test${TURN_BOX_PATHS.socket}`,
			{
				headers: { authorization: `Bearer ${grant}`, upgrade: "websocket" },
			},
		);
		expect(upgrade.status).toBe(204);
	});
});

describe("turn box socket (Durable Object side)", () => {
	const attachment = {
		boxId: "box-a",
		userId: FAKE_TURN.user_id,
		sessionId: FAKE_TURN.session_id,
		turnId: FAKE_TURN.id,
		leaseId: FAKE_TURN.lease_id,
	};

	it("acks progress and renewals under the lease, and tells a fenced box", async () => {
		const edge = await fakeEdge();
		const progress = await answerTurnBoxSocketMessage(
			attachment,
			JSON.stringify({ t: "progress", seq: 1, ...START }),
			edge.ops,
		);
		expect(progress.reply).toEqual([{ t: "ack", seq: 1, ok: true }]);
		expect(edge.row.items).toEqual(START.items);
		const renew = await answerTurnBoxSocketMessage(
			attachment,
			JSON.stringify({ t: "renew", seq: 2 }),
			edge.ops,
		);
		expect(renew.reply).toEqual([{ t: "ack", seq: 2, ok: true }]);
		// A message sent now waits: the same answer says so, with no other read.
		edge.state.sentWaiting = true;
		const before = edge.calls.length;
		const told = await answerTurnBoxSocketMessage(
			attachment,
			JSON.stringify({ t: "renew", seq: 3 }),
			edge.ops,
		);
		expect(told.reply).toEqual([{ t: "ack", seq: 3, ok: true, sent: true }]);
		const calls = edge.calls.slice(before);
		expect(calls.filter((call) => call === "renew")).toHaveLength(1);
		expect(calls).not.toContain("port");
		edge.state.sentWaiting = false;
		edge.row.cancel_requested = true;
		const stopped = await answerTurnBoxSocketMessage(
			attachment,
			JSON.stringify({ t: "progress", seq: 3, ...START }),
			edge.ops,
		);
		expect(stopped.reply).toEqual([{ t: "cancel" }]);
		edge.row.cancel_requested = false;
		edge.row.lease_id = "66666666-6666-4666-8666-666666666666";
		const zombie = await answerTurnBoxSocketMessage(
			attachment,
			JSON.stringify({ t: "progress", seq: 4, ...START }),
			edge.ops,
		);
		expect(zombie.reply).toEqual([{ t: "lease-lost" }]);
		expect(edge.row.items).toEqual(START.items);
	});

	it("refuses another user's attachment, binary and malformed messages", async () => {
		const edge = await fakeEdge();
		const wrong = await answerTurnBoxSocketMessage(
			{ ...attachment, userId: "user-2" },
			JSON.stringify({ t: "renew", seq: 1 }),
			edge.ops,
		);
		expect(wrong.reply).toEqual([{ t: "lease-lost" }]);
		expect(edge.calls).not.toContain("renew");
		for (const bad of [
			new ArrayBuffer(4),
			"not json",
			JSON.stringify({ t: "other" }),
		])
			expect(
				(await answerTurnBoxSocketMessage(attachment, bad, edge.ops)).close,
			).toBe(true);
		edge.state.revoked = true;
		const revoked = await answerTurnBoxSocketMessage(
			attachment,
			JSON.stringify({ t: "renew", seq: 1 }),
			edge.ops,
		);
		expect(revoked).toEqual({ reply: [{ t: "lease-lost" }], close: true });
	});
});

describe("EC2 enrollment", () => {
	const url = "https://edge.test/box/v1/enroll";
	const send = (
		edge: Awaited<ReturnType<typeof fakeEdge>>,
		headers: unknown = { x: 1 },
	) =>
		edge.fetchEdge(url, { method: "POST", body: JSON.stringify({ headers }) });

	it("is off (404) unless configured", async () => {
		expect((await send(await fakeEdge())).status).toBe(404);
	});

	it("gives an identity for the instance STS vouches for, and refuses the rest", async () => {
		let asked: string | null = "i-0123456789abcdef0";
		const edge = await fakeEdge({ enroll: async () => asked });
		const ok = await send(edge);
		expect(ok.status).toBe(200);
		expect(ok.headers.get("cache-control")).toBe("no-store");
		const { identity } = (await ok.json()) as { identity: string };
		const verified = await verifyTurnBoxIdentity(
			edge.keys.publicKey,
			identity,
			edge.state.now,
		);
		expect(verified?.boxId).toBe("i-0123456789abcdef0");
		asked = null;
		expect((await send(edge)).status).toBe(401);
		asked = "i-0123456789abcdef0";
		edge.state.revoked = true;
		expect((await send(edge)).status).toBe(403);
	});
});
