import { describe, expect, it } from "vitest";
import { createWebLiveSource } from "./web-live-source";

/**
 * A browser showing a chat a computer holds: what waits in that computer's
 * queue has the buttons the app there takes, and none that would do nothing.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const DEVICE = "device-1";

const lines = (data: unknown) =>
	new Response(`${JSON.stringify({ t: "result", data })}\n{"t":"end"}\n`);

function browser(app: { lists: boolean }) {
	let queue = [
		{
			kind: "userMessage",
			id: "m-1",
			text: "then the tests",
			queued: true,
			changeable: true,
		},
	];
	const calls: Record<string, unknown>[] = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body));
		if (url.endsWith("/read"))
			return lines({
				items: [],
				hasOlderItems: false,
				itemsRev: 1,
				state: "running",
				...(app.lists ? { queued: queue } : {}),
			});
		calls.push(body);
		if (body.op === "queued") {
			if (body.args.act === "remove")
				queue = queue.filter((item) => item.id !== body.messageId);
			if (body.args.act === "edit")
				queue = queue.map((item) => ({ ...item, text: body.payload.text }));
			return lines({ done: true, queued: queue });
		}
		return lines({ stopped: true });
	}) as unknown as typeof fetch;
	const { live, source } = createWebLiveSource({
		server: { queued: async () => [] } as never,
		options: { fetch: fetcher, now: () => 1 },
	});
	live.noteComputer(CHAT, DEVICE, {});
	return { live, source, calls };
}

describe("a message waiting on a computer, seen from a browser", () => {
	it("is changed on the computer: Send now, Edit and Remove", async () => {
		const { live, source, calls } = browser({ lists: true });
		await live.bridge.page?.({ chatId: CHAT, limit: 10 } as never);
		expect(await live.bridge.queued?.({ chatId: CHAT })).toMatchObject([
			{ id: "m-1", changeable: true },
		]);
		expect(
			await source.changeQueued(CHAT, { act: "send", messageId: "m-1" }),
		).toBe(true);
		await source.changeQueued(CHAT, {
			act: "edit",
			messageId: "m-1",
			text: "only the tests",
		});
		expect(await live.bridge.queued?.({ chatId: CHAT })).toMatchObject([
			{ text: "only the tests" },
		]);
		expect(await source.removeQueued(CHAT, "m-1")).toBe("removed");
		expect(calls.map((call) => (call.args as { act: string }).act)).toEqual([
			"send",
			"edit",
			"remove",
		]);
	});

	it("a message on its way has no buttons, yet a Remove still reaches the computer that took it", async () => {
		const { live, source, calls } = browser({ lists: true });
		await live.bridge.send?.({
			chatId: CHAT,
			messageId: "m-2",
			text: "one more",
			modelId: "local/claude-code/x",
		} as never);
		expect(
			(await live.bridge.queued?.({ chatId: CHAT }))?.at(-1),
		).toMatchObject({ id: "m-2", changeable: false });
		await source.removeQueued(CHAT, "m-2");
		expect(calls.at(-1)).toMatchObject({
			op: "queued",
			messageId: "m-2",
			args: { act: "remove" },
		});
	});

	it("an older app that lists nothing is never asked to change one", async () => {
		const { live, source, calls } = browser({ lists: false });
		await live.bridge.page?.({ chatId: CHAT, limit: 10 } as never);
		expect(await live.bridge.queued?.({ chatId: CHAT })).toEqual([]);
		expect(
			await source.changeQueued(CHAT, { act: "send", messageId: "m-1" }),
		).toBe(false);
		expect(calls).toEqual([]);
	});

	it("stops one command through the chat it runs in", async () => {
		const { source, calls } = browser({ lists: true });
		expect(await source.stopCommand(CHAT, "claude-1")).toBe(true);
		expect(calls).toMatchObject([
			{ op: "stop", chatId: CHAT, args: { itemId: "claude-1" } },
		]);
	});
});
