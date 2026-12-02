import { describe, expect, it, vi } from "vitest";
import { progressWake } from "./turn-box-progress-wake";

const TURN = { id: "t1", session_id: "s1", user_id: "u1" } as never;

describe("a box turn's progress wake", () => {
	it("tells the chat's object at most once per interval", async () => {
		let time = 10_000;
		const note = vi.fn(async () => true);
		const wake = progressWake(note, { intervalMs: 1000, now: () => time });
		await wake(TURN);
		time += 300;
		await wake(TURN);
		time += 300;
		await wake(TURN);
		expect(note).toHaveBeenCalledTimes(1);
		time += 500;
		await wake(TURN);
		expect(note).toHaveBeenCalledTimes(2);
	});

	it("does nothing without a note function", async () => {
		await expect(progressWake(undefined)(TURN)).resolves.toBeUndefined();
	});

	it("never fails or stalls a progress write when the note does", async () => {
		const failing = progressWake(
			async () => {
				throw new Error("object unavailable");
			},
			{ intervalMs: 0 },
		);
		await expect(failing(TURN)).resolves.toBeUndefined();
		const hanging = progressWake(() => new Promise(() => {}), {
			intervalMs: 0,
			maxWaitMs: 20,
		});
		await expect(hanging(TURN)).resolves.toBeUndefined();
	});
});
