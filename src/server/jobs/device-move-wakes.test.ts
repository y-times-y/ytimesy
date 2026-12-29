import { expect, it, vi } from "vitest";
import { deviceMoveForTurn } from "./device-move-to-cloud";

it("a chat with wakes on this computer says so before it moves, instead of losing them", async () => {
	const port = vi.fn();
	let waiting = 2;
	const ports = deviceMoveForTurn(
		{
			turn: { session_id: "abcdef12-0000-4000-8000-0000000000cc" },
			port,
			isStandalone: true,
			canMoveToCloud: false,
			localWakes: { answer: () => "", waiting: () => waiting },
		} as never,
		{} as never,
	);
	await expect(ports.plan("t1")).rejects.toThrow(/wake_me/);
	await expect(ports.move({} as never)).rejects.toThrow(/wake_me/);
	expect(port).not.toHaveBeenCalled();
	waiting = 0;
	await expect(ports.plan("t1")).rejects.toThrow(/not available/);
});

it("a chat with messages waiting on this computer does not move away from them", async () => {
	let waiting = 1;
	const ports = deviceMoveForTurn(
		{
			turn: { session_id: "abcdef12-0000-4000-8000-0000000000cc" },
			port: vi.fn(),
			isStandalone: true,
			canMoveToCloud: false,
			queuedSends: { waiting: () => waiting },
		} as never,
		{} as never,
	);
	await expect(ports.plan("t1")).rejects.toThrow(/Messages are waiting/);
	await expect(ports.move({} as never)).rejects.toThrow(/Messages are waiting/);
	waiting = 0;
	await expect(ports.plan("t1")).rejects.toThrow(/not available/);
});
