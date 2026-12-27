import { describe, expect, it } from "vitest";
import { INBOX_TTL_MS } from "#/domain/device-hub-protocol";
import { sendReplyOutcome } from "#/domain/harness-access";
import {
	createWebLiveSource,
	SEALED_MESSAGE_TTL_MS,
	WebLiveRefused,
} from "./web-live-source";

/**
 * A browser or phone reading and writing a chat that lives on a computer
 * (web-live-source.ts), over a fake of the Worker's two endpoints.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const ROUTE = "local/anthropic/claude-x";

const lines = (...parts: object[]) =>
	new Response(parts.map((part) => `${JSON.stringify(part)}\n`).join(""), {
		headers: { "content-type": "application/x-ndjson" },
	});
const failure = (error: string, status: number, extra: object = {}) =>
	Response.json({ error, ...extra }, { status });

type Computer = {
	items: { position: number; rev: number; item: unknown }[];
	/** The chat's model on the computer (its last send or pick there), and when it was set. */
	model?: string;
	modelAt?: number;
	state: string;
	online: boolean;
	/** The read fails with this: the computer is on, and did not answer in time. */
	fails?: string;
	starts: boolean;
	/** The chat moved to the cloud: this copy is a snapshot. */
	moved?: true;
};

function world(initial: Partial<Computer> = {}) {
	const computer: Computer = {
		items: [],
		state: "idle",
		online: true,
		starts: true,
		...initial,
	};
	const sent: { messageId: string; payload: Record<string, unknown> }[] = [];
	const reads: { op: string; args: unknown }[] = [];
	const notices: string[] = [];
	const serverQueued = { count: 0 };
	const movedAway: string[] = [];
	const fakeFetch = (async (url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body));
		if (url.endsWith("/read")) {
			reads.push({ op: body.op, args: body.args });
			if (!computer.online) return failure("computer-off", 404);
			if (computer.fails) return failure(computer.fails, 503);
			if (body.op === "page")
				return lines(
					{
						t: "result",
						data: {
							items: computer.items,
							hasOlderItems: false,
							itemsRev: computer.items.length,
							state: computer.state,
							...(computer.moved ? { moved: true } : {}),
							...(computer.model ? { model: computer.model } : {}),
							...(computer.modelAt ? { modelAt: computer.modelAt } : {}),
						},
					},
					{ t: "end" },
				);
			if (body.op === "since") {
				const newer = computer.items.filter(
					(row) => row.rev > (body.args.rev ?? 0),
				);
				return lines(
					{
						t: "result",
						data: {
							items: newer,
							more: false,
							itemsRev: Math.max(0, ...computer.items.map((row) => row.rev)),
							state: computer.state,
							...(computer.moved ? { moved: true } : {}),
						},
					},
					{ t: "end" },
				);
			}
			if (body.op === "detail") {
				const found = computer.items.find(
					(row) => (row.item as { id: string }).id === body.args.itemId,
				);
				return found
					? lines({ t: "result", data: found }, { t: "end" })
					: lines({ t: "error", code: "not-found" });
			}
		}
		if (url.endsWith("/send")) {
			if (!computer.starts) return failure("starts-off", 403);
			sent.push({ messageId: body.messageId, payload: body.payload });
			return Response.json(
				{ status: "queued", ...(computer.online ? {} : { offline: true }) },
				{ status: 202 },
			);
		}
		return failure("unavailable", 503);
	}) as typeof fetch;
	let clock = 1_000;
	/** What the server answers for a chat that is its own (set by a test). */
	const onServer: { view?: object; session?: object } = {};
	const server = {
		delta: async () => {
			if (onServer.view) return onServer.view;
			throw new Error("the server is not asked for a computer's content");
		},
		session: async () => {
			if (onServer.session) return onServer.session;
			throw new Error("the server is not asked for a computer's content");
		},
		older: async () => ({ items: [], hasOlderItems: false, found: false }),
		detail: async () => null,
		queued: async () => {
			serverQueued.count++;
			return [];
		},
	};
	const live = createWebLiveSource({
		server: server as never,
		options: {
			fetch: fakeFetch,
			now: () => clock,
			notify: (event) => notices.push(event),
			onMoved: (chatId) => movedAway.push(chatId),
		},
	});
	live.live.note(CHAT, {
		agentSessionId: CHAT,
		connection: { status: "connected" },
		models: [],
		listedModelId: ROUTE,
		canSend: true,
		snapshotAvailable: false,
		workspaceId: null,
		blockedListedModelIds: [],
	});
	return {
		...live,
		computer,
		sent,
		reads,
		notices,
		movedAway,
		onServer,
		serverQueued,
		advance: (ms: number) => {
			clock += ms;
		},
	};
}

const user = (id: string, text: string) => ({
	position: 0,
	rev: 1,
	item: { kind: "userMessage", id, text },
});
const agent = (id: string, text: string, position: number) => ({
	position,
	rev: position + 1,
	item: { kind: "agentMessage", id, text, phase: "final_answer" },
});

describe("reading a computer's chat live", () => {
	it("shows the computer's page in the server's view shape, with the display fields the server gave", async () => {
		const w = world({
			items: [user("u1", "question"), agent("a1", "answer", 1)],
		});
		const view = await w.source.session({ sessionId: CHAT });
		expect(view.items.map((item) => item.id)).toEqual(["u1", "a1"]);
		expect(view.turnStatus).toBe("completed");
		expect(view.connection).toEqual({ status: "connected" });
		expect(view.canSend).toBe(true);
	});

	it("names the chat's own model as the computer's page says it (a browser knows no other: the server has no record of the chat)", async () => {
		const w = world({
			items: [user("u1", "question"), agent("a1", "answer", 1)],
			model: "local/anthropic/claude-b",
			modelAt: 5_000,
		});
		const view = await w.source.session({ sessionId: CHAT });
		expect(view.listedModelId).toBe("local/anthropic/claude-b");
		expect(view.listedModelAt).toBe(5_000);
		// A computer that names none (an older app) keeps what the page knew.
		w.computer.model = undefined;
		const again = await w.source.session({ sessionId: CHAT });
		expect(again.listedModelId).toBe("local/anthropic/claude-b");
	});

	it("reads only what is new while a turn runs (a delta from the computer), and shows the running turn", async () => {
		const w = world({ items: [user("u1", "q")], state: "running" });
		const first = await w.source.delta({ sessionId: CHAT });
		expect(first.mode).toBe("full");
		const token = (first as { token: { rev: number; count: number } }).token;
		w.computer.items.push(agent("a1", "partial", 1));
		const next = await w.source.delta({
			sessionId: CHAT,
			since: token as never,
		});
		expect(w.reads.map((read) => read.op)).toEqual(["page", "since"]);
		expect(w.reads[1]?.args).toEqual({ rev: token.rev });
		expect(next).toMatchObject({
			mode: "delta",
			row: { turnStatus: "running" },
			change: { anchorId: "u1", tail: [{ id: "a1", text: "partial" }] },
			token: { rev: 2, count: 2 },
		});
		// Nothing new: no change, and the chat is read as it is.
		const same = await w.source.delta({
			sessionId: CHAT,
			since: (next as unknown as { token: never }).token,
		});
		expect(same).toMatchObject({ mode: "delta", change: null });
	});

	it("never asks the server for the queue of a chat only a computer holds (each read of a running turn did)", async () => {
		const w = world({ items: [user("u1", "q")], state: "running" });
		w.live.noteComputer(CHAT, "11111111-1111-4111-8111-111111111111", {
			canSend: true,
			sendBlockers: [],
		});
		const first = await w.source.delta({ sessionId: CHAT });
		await w.source.delta({
			sessionId: CHAT,
			since: (first as unknown as { token: never }).token,
		});
		expect(w.serverQueued.count).toBe(0);
	});

	it("a chat the page learns of just after it read the list is read from its computer, not the server's empty record", async () => {
		const w = world({ items: [user("u1", "q")] });
		const record = { agentSessionId: CHAT, items: [], turnStatus: "idle" };
		w.onServer.session = record;
		w.onServer.view = { mode: "full", view: record, token: null };
		w.live.forget(CHAT);
		// Read before the computer's list arrived: the server is all there is.
		expect((await w.source.session({ sessionId: CHAT })).items).toEqual([]);
		w.live.noteComputer(CHAT, "11111111-1111-4111-8111-111111111111");
		expect((await w.source.session({ sessionId: CHAT })).items).toHaveLength(1);
		expect(await w.source.delta({ sessionId: CHAT })).toMatchObject({
			mode: "full",
			view: { items: [{ id: "u1" }] },
		});
	});

	it("a computer that does not answer in time fails the read of its chat; the server's empty record is not the chat", async () => {
		const w = world({ items: [user("u1", "q")], fails: "slow-computer" });
		w.live.noteComputer(CHAT, "11111111-1111-4111-8111-111111111111");
		const record = { agentSessionId: CHAT, items: [], turnStatus: "idle" };
		w.onServer.session = record;
		w.onServer.view = { mode: "full", view: record, token: null };
		const slow = { code: "slow-computer" };
		await expect(w.source.session({ sessionId: CHAT })).rejects.toMatchObject(
			slow,
		);
		await expect(w.source.delta({ sessionId: CHAT })).rejects.toMatchObject(
			slow,
		);
		delete w.computer.fails;
		expect((await w.source.session({ sessionId: CHAT })).items).toHaveLength(1);
	});

	it("reads the page whole when a delta cannot say where it attaches", async () => {
		const w = world({
			items: [user("u1", "q"), agent("a1", "first", 1)],
			state: "running",
		});
		const first = await w.source.delta({ sessionId: CHAT });
		const token = (first as { token: { rev: number; count: number } }).token;
		// An item rewritten before the end, with the rows after it unchanged: not a tail.
		w.computer.items[0] = { ...user("u1", "q edited"), rev: 5 };
		const next = await w.source.delta({
			sessionId: CHAT,
			since: token as never,
		});
		expect(next.mode).toBe("full");
		expect(w.reads.map((read) => read.op)).toEqual(["page", "since", "page"]);
	});

	it("fails closed while the computer is off: no cached content is shown", async () => {
		const w = world({ items: [user("u1", "q")] });
		await w.source.session({ sessionId: CHAT });
		w.computer.online = false;
		await expect(w.live.bridge.page({ chatId: CHAT })).rejects.toMatchObject({
			code: "computer-off",
			message: "Your computer is off. Turn it on to read this chat.",
		});
	});

	it("an open chat's read while its computer is off says so and never takes the server's view (it has no record of the chat: the composer lost its model and place, and the follow-up went as a new chat)", async () => {
		const w = world({
			items: [user("u1", "q"), agent("a1", "a", 1)],
			model: ROUTE,
		});
		const first = await w.source.delta({ sessionId: CHAT });
		expect(first.mode).toBe("full");
		w.computer.online = false;
		// The open chat's next read (a delta over its token), and a whole read.
		await expect(
			w.source.delta({
				sessionId: CHAT,
				since: (first as unknown as { token: never }).token,
			}),
		).rejects.toMatchObject({ code: "computer-off" });
		await expect(w.source.session({ sessionId: CHAT })).rejects.toMatchObject({
			code: "computer-off",
		});
		// Back on: read from the computer again, with the chat's own model.
		w.computer.online = true;
		const back = await w.source.session({ sessionId: CHAT });
		expect(back.listedModelId).toBe(ROUTE);
		expect(back.items.map((item) => item.id)).toEqual(["u1", "a1"]);
	});

	it("reads an item whole", async () => {
		const w = world({ items: [user("u1", "q")] });
		expect(await w.source.detail({ sessionId: CHAT, itemId: "u1" })).toContain(
			'"id":"u1"',
		);
		expect(await w.source.detail({ sessionId: CHAT, itemId: "nope" })).toBe(
			null,
		);
	});
});

describe("sending to a computer's chat", () => {
	const send = (w: ReturnType<typeof world>, id = "msg-0001", text = "hello") =>
		w.source.send({
			chatId: CHAT,
			harnessId: "api",
			text,
			modelId: ROUTE,
			messageId: id,
		});

	it("seals the message with its route, shows it waiting, and the page counts it as sent", async () => {
		const w = world({ items: [user("u1", "q"), agent("a1", "a", 1)] });
		await w.source.session({ sessionId: CHAT });
		const answer = await send(w);
		expect(w.sent).toEqual([
			{
				messageId: "msg-0001",
				payload: { v: 1, text: "hello", modelId: ROUTE },
			},
		]);
		expect("view" in answer).toBe(true);
		const view = (
			answer as unknown as {
				view: { items: { id: string; queued?: boolean }[] };
			}
		).view;
		expect(view.items.at(-1)).toMatchObject({ id: "msg-0001", queued: true });
		expect(sendReplyOutcome(view as never, "msg-0001")).toEqual({
			kind: "sent",
		});
	});

	it("a message with files is refused with a plain line and nothing is sent (files do not travel to a computer; they were dropped silently)", async () => {
		const w = world({ items: [user("u1", "q"), agent("a1", "a", 1)] });
		await w.source.session({ sessionId: CHAT });
		const sent = w.source.send({
			chatId: CHAT,
			harnessId: "api",
			text: "read the attached notes",
			modelId: ROUTE,
			messageId: "msg-0001",
			attachments: [
				{ kind: "file", name: "notes.txt", mime: "text/plain", data: "aGk=" },
			] as never,
		});
		expect(await sent).toEqual({
			refused:
				"Files and images can't be sent to a chat on your computer from the browser yet. Text only.",
		});
		expect(w.sent).toEqual([]);
	});

	it("is busy while a sent message waits or the computer's turn runs, and idle (no polling) otherwise", async () => {
		const w = world({ items: [user("u1", "q"), agent("a1", "a", 1)] });
		expect(w.live.busy(CHAT)).toBe(false);
		await w.source.session({ sessionId: CHAT });
		expect(w.live.busy(CHAT)).toBe(false);
		await send(w);
		// The message waits for the computer.
		expect(w.live.busy(CHAT)).toBe(true);
		// The computer took it and its turn runs.
		w.computer.items.push(user("msg-0001", "hello"));
		w.computer.state = "running";
		await w.source.session({ sessionId: CHAT });
		expect(w.live.busy(CHAT)).toBe(true);
		// The answer is in and the turn is over: nothing left to watch.
		w.computer.items.push(agent("a2", "reply", 3));
		w.computer.state = "idle";
		await w.source.session({ sessionId: CHAT });
		expect(w.live.busy(CHAT)).toBe(false);
	});

	it("keeps the order of several sends and drops each once the computer's copy holds it", async () => {
		const w = world({ items: [user("u1", "q"), agent("a1", "a", 1)] });
		await w.source.session({ sessionId: CHAT });
		await send(w, "msg-0001", "first");
		await send(w, "msg-0002", "second");
		let view = await w.source.session({ sessionId: CHAT });
		expect(view.items.slice(-2).map((item) => item.id)).toEqual([
			"msg-0001",
			"msg-0002",
		]);
		// The computer started the first.
		w.computer.items.push({
			position: 2,
			rev: 3,
			item: { kind: "userMessage", id: "msg-0001", text: "first" },
		});
		view = await w.source.session({ sessionId: CHAT });
		expect(
			view.items
				.slice(-2)
				.map((item) => [item.id, (item as { queued?: boolean }).queued]),
		).toEqual([
			["msg-0001", undefined],
			["msg-0002", true],
		]);
	});

	it("when the computer is off the message waits, the page says so once, and the chat stays shown", async () => {
		const w = world({ items: [user("u1", "q"), agent("a1", "a", 1)] });
		await w.source.session({ sessionId: CHAT });
		w.computer.online = false;
		const answer = await send(w);
		expect(w.notices).toEqual(["offline"]);
		const view = (
			answer as unknown as {
				view: { items: { id: string; queued?: boolean }[] };
			}
		).view;
		expect(view.items.map((item) => item.id)).toEqual(["u1", "a1", "msg-0001"]);
		expect(view.items.at(-1)?.queued).toBe(true);
	});

	it("forgets a message the computer never took after the 10 minutes the server keeps it", async () => {
		const w = world({ items: [user("u1", "q")] });
		await w.source.session({ sessionId: CHAT });
		await send(w);
		w.advance(10 * 60_000 + 1);
		const view = await w.source.session({ sessionId: CHAT });
		expect(view.items.map((item) => item.id)).toEqual(["u1"]);
	});

	it("shows the plain refusal when the computer takes no messages from other devices", async () => {
		const w = world({ items: [user("u1", "q")], starts: false });
		await w.source.session({ sessionId: CHAT });
		const answer = await send(w);
		expect(answer).toEqual({
			refused:
				"New chats from other devices are off on this computer. Turn them on in the app's Settings.",
		});
		expect(w.sent).toEqual([]);
	});

	it("a refusal is an error the page shows as it is", () => {
		const refusal = new WebLiveRefused("busy");
		expect(refusal.message).toBe("Too many messages are waiting.");
		expect("refusal" in refusal).toBe(true);
	});

	it("does not take a send that is not on a computer route", async () => {
		const w = world({ items: [user("u1", "q")] });
		await w.source.session({ sessionId: CHAT });
		const answer = await w.source.send({
			chatId: CHAT,
			harnessId: "api",
			text: "x",
			modelId: "gpt-6.1-sol",
			messageId: "msg-0009",
		});
		expect(answer).toEqual({ declined: "not-a-local-route" });
		expect(w.sent).toEqual([]);
	});
});

it("keeps a sent message as long as the server keeps it", () => {
	expect(SEALED_MESSAGE_TTL_MS).toBe(INBOX_TTL_MS);
});

describe("a chat that moved to the cloud while a browser shows it", () => {
	it("is the server's from the read that says so: the page is told once, and the computer is not asked again", async () => {
		const w = world({ items: [user("u1", "hi"), agent("a1", "hello", 1)] });
		const first = await w.source.delta({ sessionId: CHAT } as never);
		w.onServer.view = {
			mode: "full",
			view: { agentSessionId: CHAT, items: [], listedModelId: "" },
			token: { rev: 9, count: 3 },
			queuedCount: 0,
		};
		w.computer.moved = true;
		const next = await w.source.delta({
			sessionId: CHAT,
			since: first.token,
		} as never);
		expect(next.token).toEqual({ rev: 9, count: 3 });
		expect(w.movedAway).toEqual([CHAT]);
		const asked = w.reads.length;
		await w.source.delta({ sessionId: CHAT } as never);
		expect(w.reads.length).toBe(asked);
		expect(w.live.has(CHAT)).toBe(false);
	});
});
