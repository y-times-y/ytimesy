import { describe, expect, it, vi } from "vitest";
import { sendAfterChatCreated } from "./send-after-chat-created";

const noWait = () => Promise.resolve();

describe("sendAfterChatCreated", () => {
	it("sends the message once the chat exists, not before", async () => {
		let landed: (ok: boolean) => void = () => undefined;
		const creation = new Promise<boolean>((done) => {
			landed = done;
		});
		const retry = vi.fn(() => Promise.resolve("sent" as const));
		const result = sendAfterChatCreated({ creation, retry, wait: noWait });
		await Promise.resolve();
		expect(retry).not.toHaveBeenCalled();
		landed(true);
		expect(await result).toBe("sent");
		expect(retry).toHaveBeenCalledTimes(1);
	});
	it("gives the message back when the chat could not be made", async () => {
		const retry = vi.fn(() => Promise.resolve("sent" as const));
		expect(
			await sendAfterChatCreated({
				creation: Promise.resolve(false),
				retry,
				wait: noWait,
			}),
		).toBe("unsent");
		expect(retry).not.toHaveBeenCalled();
	});
	it("treats a failing creation as not made", async () => {
		expect(
			await sendAfterChatCreated({
				creation: Promise.reject(new Error("x")),
				retry: () => Promise.resolve("sent"),
				wait: noWait,
			}),
		).toBe("unsent");
	});
	it("passes the retry's own answer back (a declined consent stays unsent)", async () => {
		expect(
			await sendAfterChatCreated({
				creation: Promise.resolve(true),
				retry: () => Promise.resolve("unsent"),
				wait: noWait,
			}),
		).toBe("unsent");
	});
	it("waits a moment for the page to commit before retrying", async () => {
		const waits: number[] = [];
		await sendAfterChatCreated({
			creation: Promise.resolve(true),
			retry: () => Promise.resolve("sent"),
			wait: (ms) => {
				waits.push(ms);
				return Promise.resolve();
			},
		});
		expect(waits).toEqual([60]);
	});
	it("answers unsent when there is nothing to retry", async () => {
		expect(
			await sendAfterChatCreated({
				creation: Promise.resolve(true),
				retry: () => undefined,
				wait: noWait,
			}),
		).toBe("unsent");
	});
});
