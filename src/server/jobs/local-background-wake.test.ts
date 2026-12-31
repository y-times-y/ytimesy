import { describe, expect, it, vi } from "vitest";
import { createLocalBackgroundWake } from "./local-background-wake";

const CHAT = "11111111-1111-4111-8111-111111111111";
const COMMAND = "22222222-2222-4222-8222-222222222222";
const ROUTE = "local/codex/gpt-6.1-sol";

const exit = (fresh: boolean) => ({
	id: COMMAND,
	label: "sleep 15; echo built",
	startedAt: 1,
	endedAt: 2,
	exitCode: 0 as const,
	stopped: null,
	outputPath: "/tmp/out",
	lastLines: "built",
	fresh,
});

function fixture(
	options: {
		idle?: boolean;
		open?: boolean;
		exits?: ReturnType<typeof exit>[];
		wake?: unknown;
		stopped?: () => boolean;
		close?: () => void;
	} = {},
) {
	const wake = vi.fn(
		async (_request: unknown) => options.wake ?? { started: true },
	);
	const observe = vi.fn(async () => options.exits ?? []);
	const watcher = createLocalBackgroundWake({
		open: () =>
			options.open === false
				? null
				: { ids: [COMMAND], folder: "/code/app", modelId: ROUTE },
		idle: () => options.idle ?? true,
		observe,
		...(options.stopped ? { stopped: options.stopped } : {}),
		...(options.close ? { close: options.close } : {}),
		wake,
		intervalMs: 60_000,
	});
	watcher.watch(CHAT);
	return { watcher, wake, observe };
}

describe("background commands of a chat on this computer", () => {
	// A person's report (desktop beta.6): a command the agent left running in a
	// chat on This computer ended, and nothing told the chat: the server's
	// watcher holds no record of such a chat.
	it("a chat the person stopped is not started by a command that ends; it hears of it after their next message", async () => {
		let stopped = true;
		const close = vi.fn();
		const f = fixture({
			exits: [exit(true)],
			stopped: () => stopped,
			close,
		});
		await f.watcher.tick();
		await f.watcher.tick();
		expect(close).toHaveBeenCalled();
		expect(f.wake).not.toHaveBeenCalled();
		stopped = false;
		await f.watcher.tick();
		expect(f.wake).toHaveBeenCalledTimes(1);
	});
	it("wakes the idle chat with the command's notice when it exits, on the chat's own model", async () => {
		const f = fixture({ exits: [exit(true)] });
		await f.watcher.tick();
		expect(f.wake).toHaveBeenCalledTimes(1);
		const request = f.wake.mock.calls[0]?.[0] as {
			chatId: string;
			modelId: string;
			text: string;
		};
		expect(request.chatId).toBe(CHAT);
		expect(request.modelId).toBe(ROUTE);
		expect(request.text).toContain("sleep 15; echo built");
		expect(request.text).toContain("Runtime notice");
	});

	it("records every exit it sees on the chat's command cards, so the chat stops showing them running", async () => {
		const close = vi.fn();
		const watcher = createLocalBackgroundWake({
			open: () => ({ ids: [COMMAND], folder: "/code/app", modelId: ROUTE }),
			idle: () => true,
			observe: async () => [exit(false)],
			close,
			wake: async () => ({ started: true }),
			intervalMs: 60_000,
		});
		watcher.watch(CHAT);
		await watcher.tick();
		watcher.stop();
		expect(close).toHaveBeenCalledWith(CHAT, [exit(false)]);
	});

	it("does not wake for an exit the agent already learnt of, nor while a command runs", async () => {
		const f = fixture({ exits: [exit(false)] });
		await f.watcher.tick();
		expect(f.wake).not.toHaveBeenCalled();
	});

	it("leaves a chat with a running turn alone: the turn observes its own commands", async () => {
		const f = fixture({ idle: false, exits: [exit(true)] });
		await f.watcher.tick();
		expect(f.observe).not.toHaveBeenCalled();
	});

	it("stops watching a chat once its timeline records no running command", async () => {
		const f = fixture({ open: false });
		await f.watcher.tick();
		expect(f.watcher.watching()).toEqual([]);
	});

	it("sends a claimed notice again when the chat did not take it", async () => {
		const f = fixture({ exits: [exit(true)], wake: { started: false } });
		await f.watcher.tick();
		await f.watcher.tick();
		expect(f.wake).toHaveBeenCalledTimes(2);
		expect(f.observe).toHaveBeenCalledTimes(1);
	});
});
