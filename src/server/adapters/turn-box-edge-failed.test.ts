import { beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeRequest } from "#/domain/turn-box-protocol";
import type { ApiTurn } from "./api-turns";

/**
 * A turn that failed on a turn server is recorded, and the owner told, by the
 * edge: the server has no database, so its own report was lost every time.
 */
const world = vi.hoisted(() => ({
	settles: [] as (string | null)[],
	reports: [] as unknown[],
	after: [] as unknown[],
}));
vi.mock("./api-turns", async (original) => ({
	...(await original<typeof import("./api-turns")>()),
	finalizeApiTurn: async () => world.settles.shift() ?? null,
}));
vi.mock("./content-free-turns", () => ({
	finalizeContentFreeTurn: async () => "failed",
}));
vi.mock("./turn-box-edge-work", () => ({
	afterBoxTurnSettled: async (_turn: unknown, input: { state: string }) => {
		world.after.push(input.state);
	},
	afterDeviceTurnSettled: async () => undefined,
}));
vi.mock("../services/interruption-monitoring", () => ({
	reportInterruption: async (event: unknown) => {
		world.reports.push(event);
	},
}));

const { createTurnBoxEdgeOps } = await import("./turn-box-edge");

const turn = (over: Record<string, unknown> = {}) =>
	({
		id: "t",
		lease_id: "l",
		session_id: "s",
		user_id: "u",
		executor: "node",
		content_home: "account",
		items_from: "m1",
		...over,
	}) as unknown as ApiTurn;
const items = [{ kind: "userMessage", id: "m1", text: "hi" }];
const failed = (failure?: unknown) =>
	finalizeRequest.parse({ state: "failed", from: "m1", items, failure });
const edge = createTurnBoxEdgeOps((run) => run());

beforeEach(() => {
	world.settles = [];
	world.reports = [];
	world.after = [];
});

describe("a failed turn of a turn server", () => {
	it("is recorded once with its cause, even when the server repeats itself", async () => {
		// The second write finds a settled turn.
		world.settles = ["failed", null];
		const cause = "model/ProviderError/Error/429/-";
		await edge.finalize(turn(), failed(cause));
		await edge.finalize(turn(), failed(cause));
		expect(world.reports).toEqual([
			{
				kind: "turn-failed",
				turnId: "t",
				sessionId: "s",
				cause,
				recovered: false,
				userVisible: true,
			},
		]);
	});

	it("is recorded without a cause from a server that does not send one yet", async () => {
		world.settles = ["failed"];
		await edge.finalize(turn(), failed());
		expect(world.reports).toMatchObject([
			{ kind: "turn-failed", cause: "not-given" },
		]);
	});

	it("is not a failure when the person pressed Stop, whatever the server says", async () => {
		// finalizeApiTurn's SQL settles a turn asked to stop as cancelled.
		world.settles = ["cancelled", "completed"];
		await edge.finalize(turn(), failed("model/x/Error/-/-"));
		await edge.finalize(turn(), { ...failed("x"), state: "completed" });
		expect(world.reports).toEqual([]);
	});

	it("records nothing for a turn on a person's computer", async () => {
		world.settles = ["failed"];
		await edge.finalize(turn({ executor: "device" }), failed("x"));
		await edge.finalize(
			turn({ executor: "device", content_home: "device" }),
			failed("x"),
		);
		expect(world.reports).toEqual([]);
	});

	it("goes on however it ended: a waiting message starts, a subagent's failure is told", async () => {
		// Left out, a message sent after Stop waited 72 s for the minute's sweep
		// (2026-12-30), and a lead was not told that its subagent had failed.
		const withMachines = createTurnBoxEdgeOps((run) => run(), {
			machines: () => ({}) as never,
		});
		world.settles = ["failed", "cancelled", "completed", null];
		for (let n = 0; n < 4; n += 1)
			await withMachines.finalize(turn(), failed("x"));
		expect(world.after).toEqual(["failed", "cancelled", "completed"]);
	});

	it("still settles when the cause is not one: only a short plain word list is kept", () => {
		for (const bad of ["line\nbreak", "<b>x</b>", "a".repeat(200), 7, {}]) {
			const input = failed(bad);
			expect(input.state).toBe("failed");
			expect(input.failure).toBeUndefined();
		}
	});
});
