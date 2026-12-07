import { describe, expect, it } from "vitest";
import {
	issueWorkspaceHostGrant,
	verifyWorkspaceHostGrant,
} from "../../domain/workspace-host-grant";
import {
	derivedWorkspaceHostSigningKey,
	workspaceHostPublicKey,
} from "../../domain/workspace-host-key";
import {
	WORKSPACE_HOST_AUDIENCE,
	workspaceHostTunnels,
} from "../../domain/workspace-host-protocol";
import {
	routeWorkspaceHostEdge,
	type WorkspaceHostEdgeDeps,
	type WorkspaceHostEdgeOps,
} from "./workspace-host-routes";

const signingKey = derivedWorkspaceHostSigningKey("r".repeat(40));
const publicKey = await workspaceHostPublicKey(signingKey);
const hostId = "0b8f6a52-4c0e-4f7a-9d1e-2a3b4c5d6e7f";
const tunnels = workspaceHostTunnels(
	JSON.stringify({
		accountId: "a".repeat(32),
		slots: [1, 2].map((slot) => ({
			slot,
			tunnelId: `00000000-0000-4000-8000-00000000000${slot}`,
			hostname: `host-${slot}.ws.example.test`,
		})),
	}),
);
if (!tunnels) throw new Error("tunnels did not parse");
const signed = {
	authorization: "AWS4-HMAC-SHA256 Credential=x, Signature=abc",
	"x-amz-date": "20261129T000000Z",
	"x-amz-security-token": "t",
	"x-ytimesy-audience": WORKSPACE_HOST_AUDIENCE,
};

function fakeOps(overrides: Partial<WorkspaceHostEdgeOps> = {}) {
	const seen = new Set<string>();
	const heartbeats: unknown[] = [];
	const ops: WorkspaceHostEdgeOps = {
		consumeEnrollment: async (digest) => {
			if (seen.has(digest)) return false;
			seen.add(digest);
			return true;
		},
		claimSlot: async () => ({
			kind: "claimed",
			hostId,
			slot: 2,
			hostname: "host-2.ws.example.test",
		}),
		heartbeat: async (id, input, hostname) => {
			heartbeats.push({ id, ...input, hostname });
			return id === hostId;
		},
		hostActive: async (id) => id === hostId,
		...overrides,
	};
	return { ops, heartbeats };
}

function deps(
	overrides: Partial<WorkspaceHostEdgeDeps> = {},
): WorkspaceHostEdgeDeps {
	return {
		signingKey,
		publicKey,
		tunnels: tunnels as NonNullable<typeof tunnels>,
		verifyInstance: async (headers) =>
			(headers as { authorization?: string } | null)?.authorization ===
			signed.authorization
				? "i-0123456789abcdef0"
				: null,
		tunnelToken: async (tunnelId) => `token-for-${tunnelId}`,
		bundle: async () => ({
			url: "https://r2.example.test/workspace-host/abc.tar.gz?sig",
			sha256: "f".repeat(64),
			version: "abc",
		}),
		ops: fakeOps().ops,
		now: () => 1_000_000,
		log: () => undefined,
		...overrides,
	};
}

const enroll = (body: unknown) =>
	new Request("https://edge.example.test/host/v1/enroll", {
		method: "POST",
		body: JSON.stringify(body),
	});

describe("POST /host/v1/enroll", () => {
	it("answers a verified instance with its slot, tunnel token, the edge key and where the program is", async () => {
		const response = await routeWorkspaceHostEdge(
			enroll({ headers: signed }),
			deps(),
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const body = (await response.json()) as Record<string, unknown>;
		expect(body).toMatchObject({
			hostId,
			slot: 2,
			hostname: "host-2.ws.example.test",
			tunnelToken: "token-for-00000000-0000-4000-8000-000000000002",
			edgePublicKey: publicKey,
			bundleUrl: "https://edge.example.test/host/v1/bundle",
			heartbeatUrl: "https://edge.example.test/host/v1/heartbeat",
		});
		expect(
			await verifyWorkspaceHostGrant(
				publicKey,
				body.grant as string,
				1_000_001,
			),
		).toMatchObject({ hostId, slot: 2 });
	});

	it("refuses what STS does not vouch for (wrong role, account or audience)", async () => {
		const response = await routeWorkspaceHostEdge(
			enroll({ headers: { ...signed, authorization: "other" } }),
			deps(),
		);
		expect(response.status).toBe(401);
	});

	it("refuses a replayed signature", async () => {
		const shared = deps();
		expect(
			(await routeWorkspaceHostEdge(enroll({ headers: signed }), shared))
				.status,
		).toBe(200);
		const replay = await routeWorkspaceHostEdge(
			enroll({ headers: signed }),
			shared,
		);
		expect(replay.status).toBe(401);
		expect(await replay.json()).toEqual({ error: "replayed" });
	});

	it("answers 503 when all slots are held and 403 for a revoked instance", async () => {
		const full = await routeWorkspaceHostEdge(
			enroll({ headers: signed }),
			deps({ ops: fakeOps({ claimSlot: async () => ({ kind: "full" }) }).ops }),
		);
		expect(full.status).toBe(503);
		expect(await full.json()).toEqual({ error: "full" });
		const revoked = await routeWorkspaceHostEdge(
			enroll({ headers: signed }),
			deps({
				ops: fakeOps({ claimSlot: async () => ({ kind: "revoked" }) }).ops,
			}),
		);
		expect(revoked.status).toBe(403);
	});

	it("passes the claim the configured slots, never a slot from the request", async () => {
		let given: unknown;
		await routeWorkspaceHostEdge(
			enroll({ headers: signed, slot: 9 }),
			deps({
				ops: fakeOps({
					claimSlot: async (_instance, slots) => {
						given = slots;
						return { kind: "full" };
					},
				}).ops,
			}),
		);
		expect(given).toEqual([
			{ slot: 1, hostname: "host-1.ws.example.test" },
			{ slot: 2, hostname: "host-2.ws.example.test" },
		]);
	});
});

describe("POST /host/v1/heartbeat", () => {
	const beat = (grant: string | null, body: unknown) =>
		new Request("https://edge.example.test/host/v1/heartbeat", {
			method: "POST",
			headers: grant ? { authorization: `Bearer ${grant}` } : {},
			body: JSON.stringify(body),
		});

	it("records capacity, free slots and version for the grant's host", async () => {
		const { ops, heartbeats } = fakeOps();
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 2 },
			1_000_000,
		);
		const response = await routeWorkspaceHostEdge(
			beat(grant, { capacity: 16, freeSlots: 9, version: "v1" }),
			deps({ ops }),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
		expect(heartbeats).toEqual([
			{
				id: hostId,
				capacity: 16,
				freeSlots: 9,
				version: "v1",
				// The slot's current name rides along, so a host enrolled under an older name is reached at the new one.
				hostname: "host-2.ws.example.test",
			},
		]);
	});

	it("accepts the heartbeat of a draining spot host: it reports no free slots, which is what keeps new work off it", async () => {
		const { ops, heartbeats } = fakeOps();
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 2 },
			1_000_000,
		);
		const response = await routeWorkspaceHostEdge(
			beat(grant, {
				capacity: 41,
				freeSlots: 0,
				draining: true,
				version: "v1",
			}),
			deps({ ops }),
		);
		expect(response.status).toBe(200);
		expect(heartbeats).toMatchObject([
			{ id: hostId, capacity: 41, freeSlots: 0 },
		]);
	});

	it("passes the fleet totals back so a host can decide to scale", async () => {
		const fleet = { hosts: 3, capacity: 150, freeSlots: 21 };
		const { ops } = fakeOps({ heartbeat: async () => fleet });
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 2 },
			1_000_000,
		);
		const response = await routeWorkspaceHostEdge(
			beat(grant, { capacity: 16, freeSlots: 9, version: "v1" }),
			deps({ ops }),
		);
		expect(await response.json()).toEqual({ ok: true, fleet });
	});

	it("gives a fresh grant when less than half of it is left", async () => {
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 2 },
			0,
		);
		const late = 13 * 60 * 60 * 1000;
		const response = await routeWorkspaceHostEdge(
			beat(grant, { capacity: 16, freeSlots: 9, version: "v1" }),
			deps({ now: () => late }),
		);
		const body = (await response.json()) as { grant?: string };
		expect(
			await verifyWorkspaceHostGrant(publicKey, body.grant ?? "", late + 1),
		).toMatchObject({ hostId });
	});

	it("refuses no grant, a bad body, and a host that lost its slot", async () => {
		expect((await routeWorkspaceHostEdge(beat(null, {}), deps())).status).toBe(
			401,
		);
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 2 },
			1_000_000,
		);
		expect(
			(await routeWorkspaceHostEdge(beat(grant, { capacity: -1 }), deps()))
				.status,
		).toBe(400);
		const gone = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId: "1b8f6a52-4c0e-4f7a-9d1e-2a3b4c5d6e7f", slot: 1 },
			1_000_000,
		);
		expect(
			(
				await routeWorkspaceHostEdge(
					beat(gone, { capacity: 1, freeSlots: 1, version: "v" }),
					deps(),
				)
			).status,
		).toBe(403);
	});
});

describe("GET /host/v1/bundle", () => {
	const get = (grant: string | null) =>
		new Request("https://edge.example.test/host/v1/bundle", {
			headers: grant ? { authorization: `Bearer ${grant}` } : {},
		});

	it("serves the published bundle link to an active host", async () => {
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 2 },
			1_000_000,
		);
		const response = await routeWorkspaceHostEdge(get(grant), deps());
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			url: "https://r2.example.test/workspace-host/abc.tar.gz?sig",
			sha256: "f".repeat(64),
			version: "abc",
		});
	});

	it("refuses no grant, a revoked host, and answers 404 while nothing is published", async () => {
		expect((await routeWorkspaceHostEdge(get(null), deps())).status).toBe(401);
		const other = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId: "1b8f6a52-4c0e-4f7a-9d1e-2a3b4c5d6e7f", slot: 1 },
			1_000_000,
		);
		expect((await routeWorkspaceHostEdge(get(other), deps())).status).toBe(403);
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 2 },
			1_000_000,
		);
		expect(
			(
				await routeWorkspaceHostEdge(
					get(grant),
					deps({ bundle: async () => null }),
				)
			).status,
		).toBe(404);
	});

	it("refuses a POST and unknown paths", async () => {
		expect(
			(
				await routeWorkspaceHostEdge(
					new Request("https://edge.example.test/host/v1/bundle", {
						method: "POST",
					}),
					deps(),
				)
			).status,
		).toBe(405);
		expect(
			(
				await routeWorkspaceHostEdge(
					new Request("https://edge.example.test/host/v1/other"),
					deps(),
				)
			).status,
		).toBe(404);
	});
});

describe("workspaceHostTunnels", () => {
	it("refuses a missing, malformed or duplicated configuration", () => {
		expect(workspaceHostTunnels(undefined)).toBeNull();
		expect(workspaceHostTunnels("not json")).toBeNull();
		expect(
			workspaceHostTunnels(
				JSON.stringify({
					accountId: "a".repeat(32),
					slots: [
						{
							slot: 1,
							tunnelId: "00000000-0000-4000-8000-000000000001",
							hostname: "a.test",
						},
						{
							slot: 1,
							tunnelId: "00000000-0000-4000-8000-000000000002",
							hostname: "b.test",
						},
					],
				}),
			),
		).toBeNull();
	});
});
