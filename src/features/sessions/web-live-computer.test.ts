import { describe, expect, it } from "vitest";
import {
	createWebLiveBridge,
	listComputer,
	startChatOnComputer,
	WebLiveRefused,
} from "./web-live-source";

/**
 * A browser reading and writing a local-only user's chat: the chat has no
 * record on the server, so the page names the computer that holds it. Over a
 * fake of the Worker's endpoints.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const DEVICE = "11111111-1111-4111-8111-111111111111";
const ROUTE = "local:anthropic:claude-x";

const lines = (...parts: object[]) =>
	new Response(parts.map((part) => `${JSON.stringify(part)}\n`).join(""), {
		headers: { "content-type": "application/x-ndjson" },
	});

type Seen = { url: string; body: Record<string, unknown> };

function world(
	answer: (seen: Seen) => Response = () =>
		lines({ t: "result", data: {} }, { t: "end" }),
) {
	const seen: Seen[] = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		const entry = { url, body: JSON.parse(String(init.body)) };
		seen.push(entry);
		return answer(entry);
	}) as typeof fetch;
	return { seen, fetcher };
}

describe("a chat the page knows by its computer", () => {
	it("names the computer in every read", async () => {
		const { seen, fetcher } = world(() =>
			lines(
				{
					t: "result",
					data: { items: [], hasOlderItems: false, itemsRev: 0, state: "idle" },
				},
				{ t: "end" },
			),
		);
		const live = createWebLiveBridge({ fetch: fetcher });
		live.noteComputer(CHAT, DEVICE);
		await live.bridge.page({ chatId: CHAT });
		expect(seen[0]?.url).toBe("/api/local-live/read");
		expect(seen[0]?.body).toMatchObject({
			sessionId: CHAT,
			deviceId: DEVICE,
			op: "page",
		});
	});

	it("keeps naming no computer for a chat the server holds", async () => {
		const { seen, fetcher } = world(() =>
			lines(
				{ t: "result", data: { items: [], itemsRev: 0, state: "idle" } },
				{ t: "end" },
			),
		);
		const live = createWebLiveBridge({ fetch: fetcher });
		live.note(CHAT, {});
		await live.bridge.page({ chatId: CHAT });
		expect(seen[0]?.body.deviceId).toBeUndefined();
	});

	it("sends live through the computer door: the message's text and route, no queue", async () => {
		const { seen, fetcher } = world(() =>
			lines({ t: "result", data: { status: "accepted" } }, { t: "end" }),
		);
		const live = createWebLiveBridge({ fetch: fetcher });
		live.noteComputer(CHAT, DEVICE);
		const answer = await live.bridge.send({
			chatId: CHAT,
			text: "hello",
			modelId: ROUTE,
			clientTurnId: crypto.randomUUID(),
			messageId: "message-0001",
		});
		expect(answer).toMatchObject({ started: false, queued: true });
		expect(seen).toHaveLength(1);
		expect(seen[0]?.url).toBe("/api/local-live/computer");
		expect(seen[0]?.body).toMatchObject({
			deviceId: DEVICE,
			op: "send",
			chatId: CHAT,
			messageId: "message-0001",
			payload: { v: 1, text: "hello", modelId: ROUTE },
		});
		expect(live.busy(CHAT)).toBe(true);
	});

	it("starts a chat from the first message with the project and the folder's opaque id", async () => {
		const { seen, fetcher } = world();
		const live = createWebLiveBridge({ fetch: fetcher });
		live.noteComputer(CHAT, DEVICE);
		await live.bridge.send({
			chatId: CHAT,
			text: "start here",
			modelId: ROUTE,
			clientTurnId: crypto.randomUUID(),
			messageId: "message-0002",
			newChat: { projectId: "project-1", folder: "folder-id-1" },
		});
		expect(seen[0]?.body.args).toEqual({
			newChat: { projectId: "project-1", folderId: "folder-id-1" },
		});
	});

	it("shows the computer's refusal as a short line, and an off computer as off", async () => {
		const refusing = world(() => lines({ t: "error", code: "starts-off" }));
		const live = createWebLiveBridge({ fetch: refusing.fetcher });
		live.noteComputer(CHAT, DEVICE);
		const error = await live.bridge
			.send({
				chatId: CHAT,
				text: "x",
				modelId: ROUTE,
				clientTurnId: crypto.randomUUID(),
				messageId: "message-0003",
			})
			.catch((caught) => caught);
		expect(error).toBeInstanceOf(WebLiveRefused);
		expect((error as WebLiveRefused).code).toBe("starts-off");
		const off = world(() =>
			Response.json({ error: "computer-off" }, { status: 404 }),
		);
		const second = createWebLiveBridge({ fetch: off.fetcher });
		second.noteComputer(CHAT, DEVICE);
		const gone = await second.bridge
			.send({
				chatId: CHAT,
				text: "x",
				modelId: ROUTE,
				clientTurnId: crypto.randomUUID(),
				messageId: "message-0004",
			})
			.catch((caught) => caught);
		expect((gone as WebLiveRefused).code).toBe("computer-off");
		// Nothing is waiting: an off computer takes nothing.
		expect(second.busy(CHAT)).toBe(false);
	});

	it("stops a turn through the computer door and says whether one was running", async () => {
		const { seen, fetcher } = world(() =>
			lines({ t: "result", data: { stopped: true } }, { t: "end" }),
		);
		const live = createWebLiveBridge({ fetch: fetcher });
		live.noteComputer(CHAT, DEVICE);
		expect(await live.bridge.stop?.({ chatId: CHAT })).toBe(true);
		expect(seen[0]?.body).toMatchObject({
			deviceId: DEVICE,
			op: "stop",
			chatId: CHAT,
		});
		// A chat the page does not know by a computer is not stopped here.
		const other = createWebLiveBridge({ fetch: fetcher });
		other.note(CHAT, {});
		expect(await other.bridge.stop?.({ chatId: CHAT })).toBe(false);
	});
});

describe("the computer's list", () => {
	it("asks for a page and returns the rows, groups and folders", async () => {
		const data = {
			rows: [{ id: CHAT, title: "A chat", state: "idle", updatedAt: 1 }],
			groups: [{ name: "app", count: 1 }],
			folders: [{ id: "f1", name: "app" }],
		};
		const { seen, fetcher } = world(() =>
			lines({ t: "result", data }, { t: "end" }),
		);
		const answer = await listComputer(
			DEVICE,
			{ limit: 20, query: "fix" },
			fetcher,
		);
		expect(answer).toEqual(data);
		expect(seen[0]?.url).toBe("/api/local-live/computer");
		expect(seen[0]?.body).toEqual({
			deviceId: DEVICE,
			op: "list",
			args: { limit: 20, query: "fix" },
		});
	});

	it("throws the refusal for an off computer or reads turned off", async () => {
		const off = world(() =>
			Response.json({ error: "computer-off" }, { status: 404 }),
		);
		await expect(listComputer(DEVICE, {}, off.fetcher)).rejects.toMatchObject({
			code: "computer-off",
		});
		const readsOff = world(() => lines({ t: "error", code: "reads-off" }));
		await expect(
			listComputer(DEVICE, {}, readsOff.fetcher),
		).rejects.toMatchObject({ code: "reads-off" });
	});
});

describe("a new chat the browser starts on a computer", () => {
	it("is placed in a folder the computer named, then known by its computer so the first message goes there", async () => {
		const { seen, fetcher } = world((entry) =>
			entry.body.op === "place"
				? lines({ t: "result", data: { chatId: CHAT } }, { t: "end" })
				: lines({ t: "result", data: { status: "accepted" } }, { t: "end" }),
		);
		const live = createWebLiveBridge({ fetch: fetcher });
		const chatId = await startChatOnComputer(
			live,
			{ deviceId: DEVICE, projectId: "p1", folderId: "f-1" },
			fetcher,
		);
		expect(chatId).toBe(CHAT);
		expect(seen[0]?.body).toMatchObject({
			deviceId: DEVICE,
			op: "place",
			args: { newChat: { projectId: "p1", folderId: "f-1" } },
		});
		await live.bridge.send({
			chatId,
			projectId: undefined,
			harnessId: "api",
			text: "hello",
			modelId: ROUTE,
			messageId: "m-1",
			newChat: { projectId: "p1", folder: "f-1" },
		} as never);
		const sent = seen.find((entry) => entry.body.op === "send");
		expect(sent?.body).toMatchObject({
			deviceId: DEVICE,
			chatId: CHAT,
			args: { newChat: { projectId: "p1", folderId: "f-1" } },
		});
	});

	it("says why when the computer's starts are off, in words the person can act on", async () => {
		const { fetcher } = world(() =>
			lines({ t: "error", code: "starts-off" }, { t: "end" }),
		);
		const live = createWebLiveBridge({ fetch: fetcher });
		await expect(
			startChatOnComputer(
				live,
				{ deviceId: DEVICE, projectId: "p1", folderId: "f-1" },
				fetcher,
			),
		).rejects.toThrow(/Settings/);
	});
});
