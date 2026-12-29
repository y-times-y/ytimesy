import { expect, it, vi } from "vitest";
import {
	generateTurnBoxKeyPair,
	issueDeviceIdentity,
} from "../../domain/turn-box-grant";

/**
 * The deployed edge's own entry (routeTurnBoxWorker), not routes assembled by
 * a test: a computer of a user in YTIMESY_LOCAL_DEVICES reaches its claim.
 * (It once dropped the device list and refused every computer.)
 */
const seen = vi.hoisted(() => ({ registered: 0, claimed: 0 }));
vi.mock("../adapters/turn-box-edge", () => ({
	createTurnBoxEdgeOps: () => ({
		deviceActive: async () => true,
		registerDevice: async () => {
			seen.registered++;
			return true;
		},
		askBeforePaid: async () => false,
		switchesModels: async () => false,
		claimDevice: async () => {
			seen.claimed++;
			return null;
		},
	}),
}));
vi.mock("../adapters/turn-box-vm-edge", () => ({
	createTurnBoxVmOps: () => ({ machines: {} }),
}));
vi.mock("../adapters/codex-subscription-transport", () => ({
	withCodexSubscriptionEgress: (_fetch: unknown, run: () => unknown) => run(),
}));
vi.mock("./background-jobs", () => ({
	admitQueuedTurns: async () => undefined,
	startBackgroundJob: async () => undefined,
}));
vi.mock("./durable-object-location", () => ({
	durableObjectLocation: () => undefined,
}));
vi.mock("./claude-relay-postgres", () => ({
	claudeCallBoxSide: () => ({}),
}));
vi.mock("./turn-box-bundle", () => ({ turnBoxBundleFromR2: undefined }));
vi.mock("../adapters/database-scope", () => ({
	withDatabaseScope: (_url: string, run: () => unknown) => run(),
}));

const { routeTurnBoxWorker } = await import("./turn-box-worker");
const { DeviceEdgeClient } = await import("../jobs/turn-box-client");

async function computer(localDevices: string | undefined) {
	const keys = await generateTurnBoxKeyPair();
	const env = {
		TURN_BOX_EDGE_PRIVATE_KEY: keys.privateKey,
		TURN_BOX_EDGE_PUBLIC_KEY: keys.publicKey,
		...(localDevices === undefined
			? {}
			: { YTIMESY_LOCAL_DEVICES: localDevices }),
		HYPERDRIVE: { connectionString: "postgres://unused" },
	} as never;
	const identity = await issueDeviceIdentity(keys.privateKey, {
		userId: "alice",
		deviceId: "44444444-4444-4444-8444-444444444444",
	});
	return new DeviceEdgeClient({
		edgeUrl: "https://edge.test",
		identity,
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
			routeTurnBoxWorker(new Request(input, init), env)) as typeof fetch,
	});
}

it("lets a computer of a user with local chats register and claim", async () => {
	const client = await computer("alice");
	expect(await client.register({ running: 0 })).toBe(true);
	expect(await client.claim()).toBeNull();
	expect(seen.registered).toBe(1);
	expect(seen.claimed).toBe(1);
});

it("tells a computer the paid-key setting only when it asks", async () => {
	const client = await computer("alice");
	await client.register({ running: 0 });
	expect(client.askBeforePaid).toBeUndefined();
	await client.register({ running: 0, readPaidSetting: true });
	expect(client.askBeforePaid).toBe(false);
	// Whether a chat may move to another subscription comes along.
	expect(client.switchesModels).toBe(false);
});

it("refuses a computer whose user does not have local chats", async () => {
	const client = await computer("bob");
	await expect(
		(async () => {
			const ok = await client.register({ running: 0 });
			if (!ok) throw new Error("refused");
			return client.claim();
		})(),
	).rejects.toThrow();
});
