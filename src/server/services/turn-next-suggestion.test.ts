import { describe, expect, it, vi } from "vitest";
import { startNextSuggestion } from "./turn-next-suggestion";

const items = [
	{ kind: "userMessage", id: "u1", text: "Fix" },
	{ kind: "userMessage", id: "u2", text: "later", queued: true },
] as never[];
const usage = { inputTokens: 1, outputTokens: 1 } as never;
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("startNextSuggestion", () => {
	it("delivers to the turn's own message only once the turn settled", async () => {
		const deliver = vi.fn(async () => {});
		const settle = startNextSuggestion({
			request: async () => ({ text: "Test it", usage }),
			deliver,
		});
		await flush();
		expect(deliver).not.toHaveBeenCalled();
		settle({ items, completed: true });
		await flush();
		expect(deliver).toHaveBeenCalledWith({
			item: items[0],
			text: "Test it",
			usage,
		});
	});
	it("keeps the usage and drops the text of a turn that did not complete", async () => {
		const deliver = vi.fn(async () => {});
		startNextSuggestion({
			request: async () => ({ text: "Test it", usage }),
			deliver,
		})({ items, completed: false });
		await flush();
		expect(deliver).toHaveBeenCalledWith({ item: items[0], text: null, usage });
	});
	it("does nothing when the request fails", async () => {
		const deliver = vi.fn(async () => {});
		startNextSuggestion({
			request: async () => {
				throw new Error("429");
			},
			deliver,
		})({ items, completed: true });
		await flush();
		expect(deliver).not.toHaveBeenCalled();
	});
});
