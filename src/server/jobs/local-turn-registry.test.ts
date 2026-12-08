import { describe, expect, it, vi } from "vitest";
import { createLocalTurnRegistry } from "./local-turn-registry";

const turn = (chatId: string, id: string) => ({
	turn: { id, session_id: chatId },
	cancelNow: vi.fn(),
});

describe("the turns this app's own window started, by chat", () => {
	it("stops a turn the server also knows (a registered one), not only a standalone one", () => {
		const aborted: string[] = [];
		const registry = createLocalTurnRegistry((id) => aborted.push(id));
		const registered = turn("chat-1", "turn-1");
		registry.add(registered);
		expect(registry.stop("chat-1")).toBe(true);
		expect(registered.cancelNow).toHaveBeenCalledTimes(1);
		expect(aborted).toEqual(["turn-1"]);
	});
	it("says no for a chat with no running turn here, so the caller may stop it the server's way", () => {
		const registry = createLocalTurnRegistry(() => undefined);
		expect(registry.stop("chat-9")).toBe(false);
	});
	it("forgets a turn that ended, and never forgets a newer turn of the same chat", () => {
		const registry = createLocalTurnRegistry(() => undefined);
		const first = turn("chat-1", "turn-1");
		const second = turn("chat-1", "turn-2");
		registry.add(first);
		registry.add(second);
		registry.remove(first);
		expect(registry.stop("chat-1")).toBe(true);
		expect(second.cancelNow).toHaveBeenCalledTimes(1);
		expect(first.cancelNow).not.toHaveBeenCalled();
		registry.remove(second);
		expect(registry.stop("chat-1")).toBe(false);
	});
});
