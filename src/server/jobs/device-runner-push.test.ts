import { afterEach, describe, expect, it } from "vitest";
import { FAKE_DEVICE, FAKE_TURN, fakeEdge } from "../edge/turn-box-fake-edge";
import { startDeviceRunner } from "./device-runner";
import { DeviceEdgeClient, DeviceNotAuthorized } from "./turn-box-client";

/**
 * The server's push to a computer that only dials out: a held wait that
 * answers when a turn is queued, then the unchanged claim. The turn itself
 * fails here (no logins, no database); these tests are about who claims what,
 * and when.
 */
const EDGE = "http://edge.test";
type Edge = Awaited<ReturnType<typeof fakeEdge>>;
const queuedTurn = (edge: Edge, id: string) =>
	edge.deviceQueue.push({
		...edge.row,
		id,
		state: "queued",
		device_id: FAKE_DEVICE,
	} as never);
const TURN_ID = "55555555-5555-4555-8555-555555555555";
const until = async (check: () => boolean, ms = 3_000) => {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end)
		await new Promise((r) => setTimeout(r, 10));
	return check();
};
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
});
const client = (edge: Edge, identity = edge.deviceIdentity) =>
	new DeviceEdgeClient({
		edgeUrl: EDGE,
		identity,
		fetch: edge.fetchEdge,
		now: () => edge.state.now,
	});
const start = (
	edge: Edge,
	extra: {
		waitMs?: number;
		pollMs?: number;
		onState?: (state: { status: string }) => void;
	} = {},
) => {
	const runner = startDeviceRunner({
		edgeUrl: EDGE,
		identity: edge.deviceIdentity,
		logins: { apiKey: async () => null, saveLogin: async () => undefined },
		allowed: () => false,
		fetch: edge.fetchEdge,
		now: () => edge.state.now,
		pollMs: extra.pollMs ?? 600_000,
		...(extra.waitMs !== undefined ? { waitMs: extra.waitMs } : {}),
		...(extra.onState ? { onState: extra.onState } : {}),
	});
	stops.push(() => runner.stop());
	return runner;
};

describe("the push to a computer", () => {
	it("delivers a queued turn to the held wait, which makes the computer claim it at once (the poll is minutes away)", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		// The turn is queued while the wait is looking (the 3rd look).
		const looked = edge.ops.deviceHasQueued;
		let looks = 0;
		edge.ops.deviceHasQueued = async (user, device) => {
			if (++looks === 3) queuedTurn(edge, TURN_ID);
			return looked(user, device);
		};
		start(edge, { waitMs: 20_000 });
		expect(await until(() => edge.calls.includes("device-claim"))).toBe(true);
		expect(edge.deviceQueue).toHaveLength(0);
	});

	it("still claims by the poll when the push is off or missed", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge, TURN_ID);
		// waitMs 0: no push at all; the 1 s poll finds the turn.
		start(edge, { waitMs: 0, pollMs: 1_000 });
		expect(await until(() => edge.deviceQueue.length === 0, 4_000)).toBe(true);
	});

	it("a push that arrives twice for one turn claims it once", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge, TURN_ID);
		const device = client(edge);
		expect(await device.waitForQueued(0)).toBe(true);
		expect(await device.waitForQueued(0)).toBe(true);
		// Two claims at the same time: one gets the turn.
		const claims = await Promise.all([device.claim(), device.claim()]);
		expect(claims.filter(Boolean)).toHaveLength(1);
	});

	it("refuses a revoked device and a forged identity, and nothing is claimed", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge, TURN_ID);
		const forged = client(edge, `${edge.deviceIdentity.slice(0, -4)}AAAA`);
		await expect(forged.waitForQueued(0)).rejects.toBeInstanceOf(
			DeviceNotAuthorized,
		);
		edge.state.deviceRevoked = true;
		await expect(client(edge).waitForQueued(0)).rejects.toBeInstanceOf(
			DeviceNotAuthorized,
		);
		const states: string[] = [];
		start(edge, { onState: (state) => states.push(state.status) });
		expect(await until(() => states.includes("refused"))).toBe(true);
		expect(edge.deviceQueue).toHaveLength(1);
	});

	it("a user who is not enabled for local chats is refused the wait", async () => {
		const edge = await fakeEdge({ deviceUsers: "someone-else" });
		await expect(client(edge).waitForQueued(0)).rejects.toBeInstanceOf(
			DeviceNotAuthorized,
		);
	});

	it("a pushed-but-unclaimed turn stays queued and a restarted runner claims it", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const first = start(edge, { waitMs: 0 });
		await first.stop();
		// The turn is queued and the computer is told, then quits before claiming.
		queuedTurn(edge, TURN_ID);
		expect(await client(edge).waitForQueued(0)).toBe(true);
		expect(edge.deviceQueue).toHaveLength(1);
		start(edge, { waitMs: 0 });
		expect(await until(() => edge.deviceQueue.length === 0)).toBe(true);
	});

	it("answers 204 when nothing waits and the wait ends", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		expect(await client(edge).waitForQueued(5_000)).toBe(false);
		expect(edge.calls.filter((c) => c === "device-wait-look").length).toBe(6);
	});
});
