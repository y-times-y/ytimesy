import { describe, expect, it } from "vitest";
import { createInboxTurns } from "./device-inbox-turns";
import type { LocalQueueOutcome } from "./local-queue";
import type { LocalSendRequest } from "./local-send";

const bytes = (value: unknown) =>
	new TextEncoder().encode(JSON.stringify(value));
const message = (id: string, text: string, chatId = "chat-1") => ({
	chatId,
	messageId: id,
	receivedAt: 1,
	plaintext: bytes({ v: 1, text, modelId: "local:anthropic:claude-x" }),
});

function setup(
	options: {
		held?: string[];
		outcome?: (request: LocalSendRequest) => LocalQueueOutcome;
	} = {},
) {
	let rows = [] as ReturnType<typeof message>[];
	const submitted: LocalSendRequest[] = [];
	const refused: { chatId: string; reason: string }[] = [];
	const held = new Set(options.held ?? []);
	const turns = createInboxTurns({
		list: () => rows,
		remove: (id) => {
			rows = rows.filter((row) => row.messageId !== id);
		},
		holds: (_chat, id) => held.has(id),
		submit: async (request) => {
			submitted.push(request);
			return (
				options.outcome?.(request) ?? {
					started: true,
					turnId: request.clientTurnId,
					messageId: request.messageId ?? "",
				}
			);
		},
		refused: (info) => refused.push(info),
		newId: (() => {
			let n = 0;
			return () => `turn-${++n}`;
		})(),
	});
	return {
		turns,
		submitted,
		refused,
		held,
		add: (...more: ReturnType<typeof message>[]) => {
			rows = [...rows, ...more];
		},
		rows: () => rows,
	};
}

describe("a stored sealed message becomes a started turn", () => {
	it("starts it like the page's own send and removes it from the inbox", async () => {
		const t = setup();
		t.add(message("m1", "hello from the phone"));
		await t.turns.drain();
		expect(t.submitted).toEqual([
			{
				chatId: "chat-1",
				text: "hello from the phone",
				sentBy: "person",
				modelId: "local:anthropic:claude-x",
				clientTurnId: "turn-1",
				messageId: "m1",
			},
		]);
		expect(t.rows()).toEqual([]);
	});

	it("keeps the order of arrival", async () => {
		const t = setup();
		t.add(message("a", "one"), message("b", "two"), message("c", "three"));
		await t.turns.drain();
		expect(t.submitted.map((request) => request.text)).toEqual([
			"one",
			"two",
			"three",
		]);
	});

	it("takes a message the chat queue keeps behind a running turn as taken", async () => {
		const t = setup({
			outcome: () => ({ started: false, queued: true, position: 1 }),
		});
		t.add(message("m1", "later"));
		await t.turns.drain();
		expect(t.rows()).toEqual([]);
		expect(t.refused).toEqual([]);
	});

	it("starts a message once however often it is stored or drained", async () => {
		const t = setup({ held: ["m1"] });
		t.add(message("m1", "already in the chat"));
		await t.turns.drain();
		expect(t.submitted).toEqual([]);
		expect(t.rows()).toEqual([]);
	});

	it("drops what is not a message, and tells nobody its content", async () => {
		const t = setup();
		t.add({
			chatId: "chat-1",
			messageId: "bad",
			receivedAt: 1,
			plaintext: new TextEncoder().encode("{}"),
		});
		await t.turns.drain();
		expect(t.submitted).toEqual([]);
		expect(t.rows()).toEqual([]);
		expect(t.refused).toEqual([{ chatId: "chat-1", reason: "not-a-message" }]);
	});

	it("shows a message that can no longer start and goes on with the next", async () => {
		const t = setup({
			outcome: (request) =>
				request.messageId === "m1"
					? { started: false, reason: "route-changed" }
					: {
							started: true,
							turnId: request.clientTurnId,
							messageId: request.messageId ?? "",
						},
		});
		t.add(message("m1", "one"), message("m2", "two"));
		await t.turns.drain();
		expect(t.refused).toEqual([{ chatId: "chat-1", reason: "route-changed" }]);
		expect(t.submitted.map((request) => request.messageId)).toEqual([
			"m1",
			"m2",
		]);
		expect(t.rows()).toEqual([]);
	});

	it("keeps messages, in order, while the runner is not ready", async () => {
		let ready = false;
		const t = setup({
			outcome: (request) =>
				ready
					? {
							started: true,
							turnId: request.clientTurnId,
							messageId: request.messageId ?? "",
						}
					: { started: false, reason: "off" },
		});
		t.add(message("m1", "one"), message("m2", "two"));
		await t.turns.drain();
		expect(t.rows().map((row) => row.messageId)).toEqual(["m1", "m2"]);
		expect(t.submitted.length).toBe(1);
		ready = true;
		await t.turns.drain();
		expect(t.rows()).toEqual([]);
	});

	it("runs one drain at a time", async () => {
		const t = setup();
		t.add(message("m1", "one"));
		await Promise.all([t.turns.drain(), t.turns.drain()]);
		expect(t.submitted.length).toBe(1);
	});
});
