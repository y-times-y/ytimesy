import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	HUB_MAX_CONNECTS_PER_10_MIN,
	HUB_MAX_REPLACES_PER_10_MIN,
	HUB_PING_MS,
	HUB_PRESENCE_MS,
} from "../../../domain/device-hub-protocol";
import {
	type FakeDevice,
	type HubHarness,
	startHubHarness,
} from "./test-harness";

/**
 * What a connected computer costs the database, measured on the real hub
 * (wrangler dev --local) with a counting stand-in for Postgres. The target is
 * about zero queries per computer in steady state: presence is written on a
 * change and every few minutes, a push and a ping cost no query.
 *
 * The "before" numbers are the old design's constants (device-runner.ts before
 * the hub): a 20 s heartbeat (1 write), a 3 s claim poll (an active check and
 * the claim, 2 reads), and the first-word held wait (an active check and a
 * queue look every second).
 */
let harness: HubHarness;
beforeAll(async () => {
	harness = await startHubHarness({ fast: false });
}, 60_000);
afterAll(async () => {
	await harness?.dispose();
});

const COMPUTERS = 60;
const uuid = (n: number) =>
	`00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const queryTotal = () =>
	Object.values(harness.state.calls).reduce((sum, n) => sum + n, 0);

describe("database queries per connected computer", () => {
	it("is zero in steady state: connect costs two queries, then pings, repeated presence and pushes cost none", async () => {
		const devices: FakeDevice[] = [];
		for (let index = 1; index <= COMPUTERS; index++) {
			const d = await harness.connectDevice({ deviceId: uuid(index) });
			expect(d.opened.ok).toBe(true);
			d.hello({ capabilities: { providers: [], folders: [] } });
			devices.push(d);
		}
		await devices[0]?.waitFor(
			() => harness.state.presence.length >= COMPUTERS,
			15_000,
		);
		const afterConnect = { ...harness.state.calls };
		// Connect: one "active" check at the route (revocation) and one presence write (the hello).
		expect(afterConnect.active).toBe(COMPUTERS);
		expect(afterConnect.present).toBe(COMPUTERS);
		expect(afterConnect.offline ?? 0).toBe(0);

		// Steady state: for 20 s every computer pings each second, repeats an
		// unchanged presence every 2 s (a hundred times the real rate), and is
		// pushed to once.
		const startedAt = Date.now();
		const queriesBefore = queryTotal();
		for (const [index, d] of devices.entries())
			void harness.notify(uuid(index + 1), "turn");
		for (let second = 0; second < 20; second++) {
			for (const d of devices) {
				d.send("ping");
				if (second % 2 === 0)
					d.send({
						t: "presence",
						running: 0,
						capabilities: { providers: [], folders: [] },
					});
			}
			await new Promise((resolve) => setTimeout(resolve, 1_000));
		}
		const seconds = (Date.now() - startedAt) / 1_000;
		const extra = queryTotal() - queriesBefore;
		const perComputerPerMinute = (extra / COMPUTERS / seconds) * 60;
		console.log(
			JSON.stringify({
				hubSteadyState: {
					computers: COMPUTERS,
					seconds: Math.round(seconds),
					extraQueries: extra,
					queriesPerComputerPerMinute: perComputerPerMinute,
				},
			}),
		);
		expect(extra).toBe(0);
		for (const d of devices) {
			expect(d.frames.filter((f) => f.t === "wake")).toHaveLength(1);
			d.close();
		}
	}, 120_000);

	it("documents the before and after at 1,000 computers (constants, not a new measurement)", () => {
		const perMinute = (everySeconds: number, queries = 1) =>
			(60 / everySeconds) * queries;
		const before = {
			heartbeat: perMinute(20), // register: 1 write
			claimPoll: perMinute(3, 2), // device active + claim
			firstWordWait: perMinute(1, 2) / 1, // held wait: active check + queue look per second
		};
		const pollOnly = before.heartbeat + before.claimPoll;
		const longPoll = pollOnly + before.firstWordWait;
		const after = 60 / (HUB_PRESENCE_MS / 1_000); // one presence write per interval
		const qps = (perComputerPerMinute: number) =>
			(perComputerPerMinute * 1_000) / 60;
		console.log(
			JSON.stringify({
				per1000Computers: {
					pollOnlyQps: Math.round(qps(pollOnly)),
					withFirstWordWaitQps: Math.round(qps(longPoll)),
					hubQps: Number(qps(after).toFixed(2)),
				},
			}),
		);
		expect(Math.round(qps(pollOnly))).toBe(717);
		expect(qps(longPoll)).toBeGreaterThan(1_500);
		// 0.2 writes per computer per minute: 3.3 per second at 1,000 computers.
		expect(qps(after)).toBeCloseTo(3.33, 1);
		expect(HUB_PING_MS).toBeGreaterThan(20_000);
	});
});

describe("limits", () => {
	it("refuses a computer that reconnects in a loop (connection rate), and does not serve its flapping", async () => {
		const flapper = uuid(9_001);
		let refused = 0;
		for (
			let attempt = 0;
			attempt < HUB_MAX_CONNECTS_PER_10_MIN + HUB_MAX_REPLACES_PER_10_MIN + 4;
			attempt++
		) {
			const d = await harness.connectDevice({ deviceId: flapper });
			if (!d.opened.ok && d.opened.status === 429) refused++;
			d.close();
		}
		expect(refused).toBeGreaterThanOrEqual(3);
	}, 60_000);
});
