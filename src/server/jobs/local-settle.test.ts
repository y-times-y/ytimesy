import { describe, expect, it, vi } from "vitest";
import type { OutboxEntry } from "../../domain/local-outgoing";
import { localRevision, localRouteId } from "../../domain/local-route";
import type { SessionItem } from "../../domain/session-item";
import { type LocalSendDeps, resumeOutbox, startLocalSend } from "./local-send";
import {
	keepForSettling,
	type SettleClient,
	settleInterrupted,
} from "./local-settle";

const CHAT = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";

function outbox(initial: OutboxEntry[] = []) {
	const entries = new Map(initial.map((entry) => [entry.turnId, entry]));
	return {
		entries,
		outboxPut: (entry: OutboxEntry) => void entries.set(entry.turnId, entry),
		outboxRemove: (turnId: string) => void entries.delete(turnId),
		outboxList: () => [...entries.values()],
	};
}

/** A client whose sessions record what they were told to finalize. */
function fakeClient(options: {
	answer?: "ok" | "duplicate" | "offline";
	contentHome?: "device";
	/** Throws to refuse a finalize (a content-free one for a chat stored in the account). */
	finalize?: (state: string, items: readonly SessionItem[]) => void;
	history?: { items: SessionItem[]; messages: unknown[] };
}) {
	const calls = {
		registered: [] as Record<string, unknown>[],
		finalized: [] as { state: string; items: readonly SessionItem[] }[],
	};
	const client: SettleClient = {
		async startSend(request) {
			calls.registered.push(request as unknown as Record<string, unknown>);
			if (options.answer === "offline") throw new Error("offline");
			if (options.answer === "duplicate")
				return {
					ok: false,
					code: "duplicate",
					message: "This message was already sent.",
				};
			const free = (request as { contentFree?: boolean }).contentFree;
			return {
				ok: true,
				grant: "grant",
				turn: { id: TURN } as never,
				messageCount: 0,
				...(free || options.contentHome
					? { contentHome: "device" as const }
					: {}),
			};
		},
		startedSession() {
			let home: "device" | undefined;
			return {
				grantArrived(_grant: string, contentHome?: "device") {
					home = contentHome;
				},
				async history() {
					return options.history ?? { items: [], messages: [] };
				},
				async finalize(state: string, items: readonly SessionItem[]) {
					options.finalize?.(state, items);
					calls.finalized.push({ state, items: home ? [] : items });
					return state;
				},
			} as never;
		},
	};
	return { client, calls };
}

describe("keeping an interrupted turn to settle", () => {
	it("keeps a turn the server already holds, content-free when the app runs that way", () => {
		const box = outbox();
		keepForSettling(box, { chatId: CHAT, turnId: TURN }, { contentFree: true });
		expect(box.outboxList()).toEqual([
			expect.objectContaining({
				chatId: CHAT,
				turnId: TURN,
				interrupted: true,
				registered: true,
				contentFree: true,
			}),
		]);
	});

	it("marks a send the server never answered: it registers with its own text first, then settles", () => {
		const real: OutboxEntry = {
			chatId: CHAT,
			turnId: TURN,
			leaseId: "l",
			messageId: "m",
			startedAt: 1,
			text: "hello",
			modelId: "local/anthropic/x",
		};
		const box = outbox([real]);
		keepForSettling(box, { chatId: CHAT, turnId: TURN }, {});
		expect(box.outboxList()).toEqual([{ ...real, interrupted: true }]);
	});
});

describe("settling an interrupted turn with the server", () => {
	const kept = (extra: Partial<OutboxEntry> = {}): OutboxEntry => ({
		chatId: CHAT,
		turnId: TURN,
		leaseId: "33333333-3333-4333-8333-333333333333",
		messageId: "44444444-4444-4444-8444-444444444444",
		startedAt: 1_000,
		text: "-",
		modelId: "local/anthropic/x",
		interrupted: true,
		registered: true,
		...extra,
	});

	it("a content-free turn: re-registers (the same turn id), finalizes it cancelled with no items, and forgets it", async () => {
		const box = outbox([kept({ contentFree: true })]);
		const { client, calls } = fakeClient({});
		const result = await settleInterrupted({ client, outbox: box });
		expect(result).toEqual({ settled: 1, dropped: 0, waiting: 0 });
		expect(calls.registered[0]).toMatchObject({
			turnId: TURN,
			chatId: CHAT,
			contentFree: true,
		});
		expect(calls.registered[0]).not.toHaveProperty("text");
		expect(calls.finalized).toEqual([{ state: "cancelled", items: [] }]);
		expect(box.outboxList()).toEqual([]);
	});

	it("a turn whose content the server holds: finalizes cancelled with the server's own saved items", async () => {
		const box = outbox([kept()]);
		const saved = [{ kind: "userMessage", id: "u1", text: "hi" }] as never;
		const { client, calls } = fakeClient({
			history: { items: saved, messages: [] },
		});
		await settleInterrupted({ client, outbox: box });
		expect(calls.finalized).toEqual([{ state: "cancelled", items: saved }]);
		expect(box.outboxList()).toEqual([]);
	});

	it("falls back to the items path when the content-free finalize is refused (a chat stored in the account)", async () => {
		const box = outbox([kept({ contentFree: true })]);
		let tries = 0;
		const { client, calls } = fakeClient({
			finalize: () => {
				tries++;
				if (tries === 1) throw new Error("Turn box finalize failed (400).");
			},
			history: { items: [], messages: [] },
		});
		const result = await settleInterrupted({ client, outbox: box });
		expect(result.settled).toBe(1);
		expect(calls.registered).toHaveLength(2);
		expect(calls.registered[1]).toHaveProperty("text");
		expect(box.outboxList()).toEqual([]);
	});

	it("drops the entry when the server no longer runs the turn (finished, requeued or gone): nothing to settle", async () => {
		const box = outbox([kept()]);
		const { client, calls } = fakeClient({ answer: "duplicate" });
		expect(await settleInterrupted({ client, outbox: box })).toEqual({
			settled: 0,
			dropped: 1,
			waiting: 0,
		});
		expect(calls.finalized).toEqual([]);
		expect(box.outboxList()).toEqual([]);
	});

	it("keeps the entry while the server is unreachable, and settles on the next pass", async () => {
		const box = outbox([kept()]);
		const down = fakeClient({ answer: "offline" });
		expect(
			await settleInterrupted({ client: down.client, outbox: box }),
		).toEqual({ settled: 0, dropped: 0, waiting: 1 });
		expect(box.outboxList()).toHaveLength(1);
		const up = fakeClient({});
		expect(
			await settleInterrupted({ client: up.client, outbox: box }),
		).toMatchObject({ settled: 1 });
		expect(box.outboxList()).toEqual([]);
	});

	it("never settles a turn this process runs", async () => {
		const box = outbox([kept()]);
		const { client, calls } = fakeClient({});
		await settleInterrupted({ client, outbox: box, live: new Set([TURN]) });
		expect(calls.registered).toEqual([]);
		expect(box.outboxList()).toHaveLength(1);
	});

	it("leaves a send that is not registered yet to the outbox's own registration, which then keeps it for settling", async () => {
		const box = outbox([kept({ registered: undefined, text: "hello" })]);
		const first = fakeClient({});
		await settleInterrupted({ client: first.client, outbox: box });
		expect(first.calls.registered).toEqual([]);
		const answers = fakeClient({});
		await resumeOutbox({
			client: answers.client,
			store: { discardTurn: () => undefined },
			outbox: box,
			live: new Set(),
			refused: () => undefined,
		});
		expect(answers.calls.registered[0]).toMatchObject({ text: "hello" });
		expect(box.outboxList()).toEqual([
			expect.objectContaining({ interrupted: true, registered: true }),
		]);
	});

	it("the outbox's own pass never registers or discards an entry that only waits to be settled", async () => {
		const box = outbox([kept()]);
		const { client, calls } = fakeClient({ answer: "duplicate" });
		const discarded: string[] = [];
		await resumeOutbox({
			client,
			store: {
				discardTurn: (_chat: string, turn: string) => void discarded.push(turn),
			},
			outbox: box,
			live: new Set(),
			refused: () => undefined,
		});
		expect(calls.registered).toEqual([]);
		expect(discarded).toEqual([]);
		expect(box.outboxList()).toHaveLength(1);
	});
});

describe("continuing a chat whose last turn was interrupted or stopped", () => {
	const ROUTE = localRouteId("anthropic", "claude-sonnet-5-5");
	const history = [
		{ role: "user", content: "first" },
		{
			role: "assistant",
			content: [
				{ type: "text", text: "looking" },
				{
					type: "tool-call",
					toolCallId: "call-1",
					toolName: "bash",
					input: {},
				},
			],
		},
	];
	async function send(lastState: string) {
		const seeded: { messages: unknown[] }[] = [];
		const session = {
			seedHistory: (value: { messages: unknown[] }) => seeded.push(value),
			grantArrived: () => undefined,
			grantRefused: () => undefined,
			cancelNow: () => undefined,
			portCache: null,
			awaitGrant: () => undefined,
		};
		const deps = {
			client: {
				startSend: vi.fn(async () => ({
					ok: true as const,
					grant: "g",
					turn: {} as never,
					messageCount: 0,
				})),
				startedSession: () => session as never,
			},
			store: {
				chat: () => ({ state: "idle", incomplete: false }),
				messages: () => history,
				lastTurn: () => ({ state: lastState }),
				discardTurn: () => undefined,
			},
			userId: "u",
			lastRoute: () => ({
				modelId: "claude-sonnet-5-5",
				revision: localRevision("anthropic"),
			}),
			run: async () => undefined,
			refused: () => undefined,
		} satisfies LocalSendDeps;
		const result = await startLocalSend(deps, {
			sentBy: "person",
			chatId: CHAT,
			text: "carry on",
			modelId: ROUTE,
			clientTurnId: TURN,
		});
		return { result, seeded };
	}

	it.each(["interrupted", "cancelled"])(
		"starts on this computer after a %s turn, closing its unanswered tool call",
		async (state) => {
			const { result, seeded } = await send(state);
			expect(result).toMatchObject({ started: true });
			const messages = seeded[0]?.messages as {
				role: string;
				content: unknown;
			}[];
			// The call gets a stand-in result right after it, then the new message.
			expect(messages.map((m) => m.role)).toEqual([
				"user",
				"assistant",
				"tool",
				"user",
			]);
			expect(JSON.stringify(messages[2])).toContain("call-1");
		},
	);

	it("a failed or running turn still goes the server's way", async () => {
		expect((await send("failed")).result).toEqual({
			started: false,
			reason: "no-local-copy",
		});
	});
});
