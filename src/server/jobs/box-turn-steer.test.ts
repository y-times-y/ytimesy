import { describe, expect, it, vi } from "vitest";

vi.mock("../adapters/database", () => ({
	database: () => {
		throw new Error("The box has no database.");
	},
	withDatabaseScope: async (_: unknown, run: () => unknown) => run(),
}));

import { scenario } from "./box-turn-scenario";

describe("a message sent now to a turn on a box", () => {
	// The whole box program over the real routes: what is not in it is the
	// network between a box and the edge (add one round trip).
	it("drops the answer being written at the next renewal; the same turn reads it, once", async () => {
		const sent = "stop and say PELICAN";
		let sentAt = 0;
		let readAt = 0;
		let inbox: unknown[] = [];
		let clock: ReturnType<typeof setInterval> | undefined;
		const s = await scenario({
			model: [{ words: 300 }, { text: "PELICAN" }],
			inbox: () => inbox,
			onModel: (n, edge) => {
				if (n === 2) readAt = Date.now();
				if (n !== 1) return;
				// The edge's and the box's clock stands still by itself; a renewal is due by it.
				const from = Date.now() - edge.state.now;
				clock = setInterval(() => {
					edge.state.now = Date.now() - from;
				}, 50);
				setTimeout(() => {
					sentAt = Date.now();
					edge.state.sentWaiting = true;
					inbox = [
						{
							id: "s1",
							message: sent,
							queued_send: {
								item: { kind: "userMessage", id: "s1", text: sent },
								released: true,
							},
						},
					];
				}, 1_500);
			},
		});
		(s.edge.state.ports as Record<string, unknown>).peerInboxAccept =
			async () => {
				inbox = [];
				s.edge.state.sentWaiting = false;
				return null;
			};
		await s.run().finally(() => clearInterval(clock));
		const seconds = (readAt - sentAt) / 1000;
		console.info(`BOX STEER while writing: read after ${seconds.toFixed(1)} s`);
		expect(s.modelCalls()).toBe(2);
		expect(s.modelBodies[1]?.split(sent)).toHaveLength(2);
		expect(s.modelBodies[1]).toContain("add a file");
		// What it had written goes with it: to the model, and to the thread before
		// the message (the words are the scripted model's: w1 w2 ...).
		expect(s.modelBodies[1]).toMatch(/w1 w2 .*cut off there.*PELICAN/s);
		const thread = (
			s.edge.row.items as { kind: string; text?: string; streaming?: boolean }[]
		).filter(({ kind }) => kind === "agentMessage" || kind === "userMessage");
		expect(
			thread
				.map(({ kind, text }) => `${kind}: ${text?.slice(0, 20)}`)
				.slice(-3),
		).toEqual([
			"agentMessage: w1 w2 w3 w4 w5 w6 w7",
			`userMessage: ${sent}`,
			"agentMessage: PELICAN",
		]);
		expect(thread.at(-3)?.streaming).toBe(false);
		// A renewal every 5 s says so; the whole answer would take 30 s.
		expect(seconds).toBeLessThan(8);
		expect(s.finalizes).toHaveLength(1);
		expect(s.edge.row.state).toBe("completed");
	}, 60_000);
});
