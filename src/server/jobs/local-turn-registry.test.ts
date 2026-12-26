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
	it("tells who waits for a stopped turn once it is over, not when a newer turn of the chat goes on", async () => {
		const registry = createLocalTurnRegistry(() => undefined);
		const first = turn("chat-1", "turn-1");
		registry.add(first);
		let over = false;
		const waiting = registry.ended("chat-1").then(() => {
			over = true;
		});
		await Promise.resolve();
		expect(over).toBe(false);
		registry.add(turn("chat-1", "turn-2"));
		registry.remove(first);
		await waiting;
		expect(over).toBe(true);
		await registry.ended("chat-without-a-turn");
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
	it("a Stop that arrives while the send is still starting stops the turn the moment it exists", () => {
		const aborted: string[] = [];
		const registry = createLocalTurnRegistry((id) => aborted.push(id));
		registry.starting("chat-1");
		// The window's Stop, before the turn is registered anywhere.
		expect(registry.stop("chat-1")).toBe(true);
		const late = turn("chat-1", "turn-1");
		registry.add(late);
		expect(late.cancelNow).toHaveBeenCalledTimes(1);
		expect(aborted).toEqual(["turn-1"]);
	});
	it("forgets a Stop asked of a send that never became a turn, so the next send is not stopped", () => {
		const registry = createLocalTurnRegistry(() => undefined);
		registry.starting("chat-1");
		registry.stop("chat-1");
		registry.startFinished("chat-1");
		const next = turn("chat-1", "turn-2");
		registry.add(next);
		expect(next.cancelNow).not.toHaveBeenCalled();
	});
	it("does not stop a chat that is not starting anything", () => {
		const registry = createLocalTurnRegistry(() => undefined);
		expect(registry.stop("chat-1")).toBe(false);
		const next = turn("chat-1", "turn-3");
		registry.add(next);
		expect(next.cancelNow).not.toHaveBeenCalled();
	});
});
