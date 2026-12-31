import { afterEach, expect, it, vi } from "vitest";
import { boxIsLeaving } from "./box-leaving";
import { runTurnRunnerBox } from "./box-runner";
import type { TurnBoxEdgeClient } from "./turn-box-client";

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const metadata = (state: Response) =>
	vi.fn(async (url: RequestInfo | URL) =>
		String(url).endsWith("/api/token") ? new Response("token") : state,
	) as unknown as typeof fetch;

it("reads from the instance's metadata whether its group lets it go", async () => {
	expect(await boxIsLeaving(metadata(new Response("Terminated")))).toBe(true);
	expect(await boxIsLeaving(metadata(new Response("InService")))).toBe(false);
	expect(await boxIsLeaving(metadata(new Response("", { status: 404 })))).toBe(
		false,
	);
	expect(
		await boxIsLeaving(
			vi.fn(async () => {
				throw new Error("no metadata");
			}) as unknown as typeof fetch,
		),
	).toBe(false);
});

async function box(leaving: { now: boolean }) {
	const client = {
		latestVersion: null as string | null,
		register: vi.fn(async () => true),
		claim: vi.fn(async () => null),
	};
	const restarted = vi.fn();
	const runner = await runTurnRunnerBox({
		env: {
			YTIMESY_MODEL_EXECUTION_TARGET: "durable-object",
			YTIMESY_BUILD_ID: "old-version",
			YTIMESY_TURN_BOX_POLL_MS: "1000",
		},
		client: client as unknown as TurnBoxEdgeClient,
		signalHandlers: false,
		onUpgradeReady: restarted,
		isLeaving: async () => leaving.now,
	});
	return { client, restarted, runner };
}

it("takes no new turn, stops counting as room and never restarts once it is leaving", async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	const leaving = { now: false };
	const { client, restarted } = await box(leaving);
	await vi.advanceTimersByTimeAsync(30_000);
	expect(client.claim.mock.calls.length).toBeGreaterThan(5);

	leaving.now = true;
	await vi.advanceTimersByTimeAsync(10_000);
	const claims = client.claim.mock.calls.length;
	const registrations = client.register.mock.calls.length;
	// A program published now would restart a box, and a restarted box claims.
	client.latestVersion = "new-version";
	await vi.advanceTimersByTimeAsync(120_000);
	expect(client.claim.mock.calls.length).toBe(claims);
	expect(client.register.mock.calls.length).toBe(registrations);
	expect(restarted).not.toHaveBeenCalled();
});

it("a box started again while it is leaving never claims", async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	const { client } = await box({ now: true });
	await vi.advanceTimersByTimeAsync(60_000);
	expect(client.claim).not.toHaveBeenCalled();
	expect(client.register).not.toHaveBeenCalled();
});

it("logs its load once a minute as one JSON line", async () => {
	vi.useFakeTimers();
	const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
	await box({ now: false });
	await vi.advanceTimersByTimeAsync(120_000);
	const lines = info.mock.calls
		.map(([line]) => String(line))
		.filter((line) => line.includes("turn_box.load"));
	expect(lines).toHaveLength(2);
	expect(JSON.parse(lines[0] as string)).toMatchObject({
		busyPercent: 0,
		running: 0,
	});
});
