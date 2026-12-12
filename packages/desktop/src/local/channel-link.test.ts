import { describe, expect, it } from "vitest";
import {
	type ChannelToMain,
	type ChannelToWorker,
	handleWorkerChannelMessage,
	isChannelToMain,
	workerChannelHandler,
} from "./channel-link.ts";
import type { RemoteChannelHost } from "./remote-channel-host.ts";

const CHAT = "22222222-2222-4222-8222-222222222222";
const viewer = { id: "viewer-1", label: "Chrome on Mac" };

/** The worker's half and the main process's half, back to back. */
function wire(host: RemoteChannelHost, folderOf = () => "/code/app") {
	const toWorker: ((message: ChannelToWorker) => void)[] = [];
	const posted: ChannelToMain[] = [];
	const main = (message: ChannelToMain) => {
		posted.push(message);
		handleWorkerChannelMessage(host, message, (answer) => {
			for (const listener of toWorker) listener(answer);
		});
	};
	const handler = workerChannelHandler({
		post: (message) => queueMicrotask(() => main(message)),
		onMessage: (listener) => toWorker.push(listener),
		folderOf,
	});
	return { handler, posted };
}

describe("the channel between the runner and the main process", () => {
	it("carries a call with the chat's folder and the viewer, and its answer back", async () => {
		const seen: unknown[] = [];
		const { handler } = wire({
			serve: async (call, context) => {
				seen.push({ call, folder: context.folder, viewer: context.viewer });
				return { ok: true, data: { paths: ["a.ts"] } };
			},
		});
		const answer = await handler(
			CHAT,
			{ m: "files.list" },
			{
				viewer,
				signal: new AbortController().signal,
				emit: async () => "ok",
			},
		);
		expect(answer).toEqual({ ok: true, data: { paths: ["a.ts"] } });
		expect(seen).toEqual([
			{ call: { m: "files.list" }, folder: "/code/app", viewer },
		]);
	});

	it("streams lines one at a time: the next waits until the viewer took the last", async () => {
		const outcomes: string[] = [];
		const { handler } = wire({
			serve: async (_call, context) => {
				for (const n of [1, 2, 3]) outcomes.push(await context.emit({ n }));
				return { ok: true, data: undefined };
			},
		});
		const emitted: unknown[] = [];
		let inFlight = 0;
		let most = 0;
		const answer = await handler(
			CHAT,
			{ m: "hello" },
			{
				viewer,
				signal: new AbortController().signal,
				emit: async (data) => {
					inFlight++;
					most = Math.max(most, inFlight);
					await new Promise((resolve) => setTimeout(resolve, 5));
					emitted.push(data);
					inFlight--;
					return "ok";
				},
			},
		);
		expect(answer).toEqual({ ok: true, data: undefined });
		expect(emitted).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
		expect(outcomes).toEqual(["ok", "ok", "ok"]);
		expect(most).toBe(1);
	});

	it("a viewer that leaves aborts the main process's work", async () => {
		let aborted = false;
		const { handler, posted } = wire({
			serve: (_call, context) =>
				new Promise((resolve) => {
					context.signal.addEventListener("abort", () => {
						aborted = true;
						resolve({ ok: true, data: undefined });
					});
				}),
		});
		const controller = new AbortController();
		const answer = handler(
			CHAT,
			{ m: "hello" },
			{ viewer, signal: controller.signal, emit: async () => "ok" },
		);
		await new Promise((resolve) => setTimeout(resolve, 10));
		controller.abort();
		await answer;
		expect(aborted).toBe(true);
		expect(posted.some((message) => message.type === "channel-cancel")).toBe(
			true,
		);
	});

	it("a chat with no folder here is still asked (the host says no-folder), and stray messages are not the channel's", async () => {
		const folders: (string | null)[] = [];
		const { handler } = wire(
			{
				serve: async (_call, context) => {
					folders.push(context.folder);
					return { ok: false, code: "no-folder" };
				},
			},
			() => null as never,
		);
		expect(
			await handler(
				CHAT,
				{ m: "files.list" },
				{
					viewer,
					signal: new AbortController().signal,
					emit: async () => "ok",
				},
			),
		).toEqual({ ok: false, code: "no-folder" });
		expect(folders).toEqual([null]);
		expect(isChannelToMain({ type: "browser-call" })).toBe(false);
		expect(isChannelToMain({ type: "channel-call" })).toBe(true);
	});
});
