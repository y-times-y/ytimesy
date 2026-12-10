import { describe, expect, it } from "vitest";
import { FAKE_DEVICE, FAKE_TURN, fakeEdge } from "../edge/turn-box-fake-edge";
import { DeviceEdgeClient } from "./turn-box-client";

/**
 * A computer's own turn shows its window the items before the server has
 * them (the first words do not wait for the write, push and read).
 */
const TURN_ID = "55555555-5555-4555-8555-555555555555";
type Edge = Awaited<ReturnType<typeof fakeEdge>>;
const queuedTurn = (edge: Edge) =>
	edge.deviceQueue.push({
		...edge.row,
		id: TURN_ID,
		state: "queued",
		device_id: FAKE_DEVICE,
	} as never);
const user = { kind: "userMessage", id: "item-start", text: "hi" };
const answer = { kind: "agentMessage", id: "a1", text: "Hello" };

describe("local progress to the window", () => {
	it("hands the first items over at once and the last one settled, while the server write still goes", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge);
		const events: { items: number; settled?: string; written: number }[] = [];
		const device = new DeviceEdgeClient({
			edgeUrl: "http://edge.test",
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
			onLocalProgress: (event) =>
				events.push({
					items: event.items.length,
					...(event.settled ? { settled: event.settled } : {}),
					written: edge.state.written.length,
				}),
		});
		const session = await device.claim();
		expect(session).not.toBeNull();
		session?.publishProgress([user, answer] as never);
		// Before any write to the server for it.
		expect(events).toEqual([{ items: 2, written: 0 }]);
		await session?.finalize("completed", [user, answer] as never);
		expect(events.at(-1)).toMatchObject({ items: 2, settled: "completed" });
		expect(edge.state.written.some((w) => w.path === "finalize")).toBe(true);
	});

	it("a failing window never fails the turn", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge);
		const device = new DeviceEdgeClient({
			edgeUrl: "http://edge.test",
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
			onLocalProgress: () => {
				throw new Error("window gone");
			},
		});
		const session = await device.claim();
		await expect(session?.finalize("completed", [user] as never)).resolves.toBe(
			"completed",
		);
	});
});
