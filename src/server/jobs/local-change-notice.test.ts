import { afterEach, describe, expect, it, vi } from "vitest";
import { createChangeNotice } from "./local-change-notice";

afterEach(() => vi.useRealTimers());

describe("the computer's chat-changed notice", () => {
	it("sends the first change at once, then one trailing notice for a burst", () => {
		vi.useFakeTimers();
		const sent: [string, number][] = [];
		const notice = createChangeNotice({
			send: (chatId, n) => {
				sent.push([chatId, n]);
				return true;
			},
			gapMs: 1_000,
			now: () => Date.now(),
		});
		notice.changed("a");
		expect(sent).toEqual([["a", 1]]);
		for (let i = 0; i < 20; i++) notice.changed("a");
		expect(sent).toHaveLength(1);
		vi.advanceTimersByTime(999);
		expect(sent).toHaveLength(1);
		vi.advanceTimersByTime(2);
		// The last change is never left unsaid: one notice, with the counter.
		expect(sent).toEqual([
			["a", 1],
			["a", 21],
		]);
		// Quiet afterwards: nothing is scheduled while nothing changes.
		vi.advanceTimersByTime(60_000);
		expect(sent).toHaveLength(2);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("counts chats separately and sends after a quiet gap at once", () => {
		vi.useFakeTimers();
		const sent: string[] = [];
		const notice = createChangeNotice({
			send: (chatId) => {
				sent.push(chatId);
				return true;
			},
			gapMs: 500,
			now: () => Date.now(),
		});
		notice.changed("a");
		notice.changed("b");
		expect(sent).toEqual(["a", "b"]);
		vi.advanceTimersByTime(600);
		notice.changed("a");
		expect(sent).toEqual(["a", "b", "a"]);
	});

	it("stop cancels what is waiting", () => {
		vi.useFakeTimers();
		const sent: string[] = [];
		const notice = createChangeNotice({
			send: (chatId) => {
				sent.push(chatId);
				return true;
			},
			gapMs: 500,
			now: () => Date.now(),
		});
		notice.changed("a");
		notice.changed("a");
		notice.stop();
		vi.advanceTimersByTime(5_000);
		expect(sent).toEqual(["a"]);
		notice.changed("a");
		expect(sent).toEqual(["a"]);
	});
});
