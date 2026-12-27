import { expect, it, vi } from "vitest";
import type { QueuedSend } from "#/domain/local-outgoing";
import { localRevision } from "#/domain/local-route";
import { paidModelQuestion, paidModelYes } from "#/domain/paid-model";
import type { ThreadModel } from "#/domain/y-squared-models";
import { type LocalHelperRecord, memoryHelperStorage } from "./local-helpers";
import { createLocalOwnModel } from "./local-own-model";
import type { LocalSendRequest } from "./local-send";

const model = (id: string, over: Partial<ThreadModel> = {}): ThreadModel => ({
	id,
	label: id,
	harness: "api",
	route: "This computer",
	tier: null,
	reasoning: ["low", "high"],
	defaultReasoning: "low",
	speeds: [],
	usable: true,
	billing: "plan",
	...over,
});
const LUNA = "local/codex/gpt-6-luna";
const OPUS = "local/claude-code/opus";
const KEY = "local/openai/gpt-6-sol";
const keyModel = model(KEY, { billing: "key", label: "Sol" });
const models = [
	model(LUNA),
	model(OPUS),
	keyModel,
	// Never offered here, whatever a list holds.
	model("claude-code/opus-cloud"),
];
const turn = {
	session_id: "chat",
	model_id: "gpt-6-luna",
	connection_revision: localRevision("codex"),
	settings: { reasoning: "low", speed: "fast" },
};
const person = (text: string) => ({
	kind: "userMessage",
	id: text,
	text,
	sentBy: "person",
});
const helper = {
	id: "helper",
	parentId: "chat",
	rootId: "chat",
	role: "researcher",
	listedModelId: LUNA,
	budget: { steps: 9, minutes: 9, tokens: 9, reasoning: "low" },
	turnStatus: "running",
} as unknown as LocalHelperRecord;

function app(over: { ask?: () => Promise<boolean> } = {}) {
	const queue: QueuedSend[] = [];
	const items: Record<string, unknown[]> = { chat: [person("go")] };
	const helpers = memoryHelperStorage();
	helpers.put(helper);
	const submit = vi.fn(async (request: LocalSendRequest) => {
		queue.push({ ...request, queuedAt: 1 } as unknown as QueuedSend);
		return { started: false, queued: true };
	});
	const noteModel = vi.fn();
	const own = createLocalOwnModel({
		models: () => models,
		askBeforePaid: over.ask ?? (async () => true),
		items: (id) => items[id] ?? [],
		helpers,
		queue: {
			queueList: (id) => queue.filter((entry) => entry.chatId === id),
			queueUpdate: (entry) => {
				queue[queue.findIndex((held) => held.messageId === entry.messageId)] =
					entry;
			},
		},
		submit,
		noteModel,
		drop: (_chat, id) =>
			void queue.splice(
				queue.findIndex((entry) => entry.messageId === id),
				1,
			),
	});
	return { own, queue, items, helpers, submit, noteModel };
}
const waits = (messageId: string, modelId: string, variant?: string) =>
	({ chatId: "chat", messageId, modelId, variant }) as QueuedSend;
const wake = (over = {}) =>
	({
		chatId: "chat",
		text: "A command ended",
		sentBy: "wake",
		modelId: LUNA,
		clientTurnId: "t",
		...over,
	}) as LocalSendRequest;

it("changes the chat's model here and carries on in the app's own queue", async () => {
	const { own, submit, noteModel } = app();
	expect(
		await own.answer(
			turn,
			{ model: OPUS, reasoning: "high", continue: true },
			true,
		),
	).toMatchObject({ changed: true, endsTurn: true });
	expect(noteModel).toHaveBeenCalledWith("chat", OPUS);
	expect(submit).toHaveBeenCalledWith(
		expect.objectContaining({
			sentBy: "wake",
			modelId: OPUS,
			variant: "high",
			messageId: expect.stringMatching(/^own-model:/),
		}),
	);
	// Another model may not have the speed.
	expect(submit.mock.calls[0]?.[0]).not.toHaveProperty("speed");
});

it("does not promise a turn a chat the server also holds could not start here", async () => {
	const { own, submit } = app();
	const answer = await own.answer(turn, { model: OPUS, continue: true }, false);
	expect(answer).toMatchObject({ changed: true });
	expect(answer).not.toHaveProperty("endsTurn");
	expect(submit).not.toHaveBeenCalled();
});

it("offers only this computer's models", async () => {
	const { own } = app();
	expect(
		await own.answer(turn, { model: "claude-code/opus-cloud" }, true),
	).toMatchObject({ changed: false });
});

it("moves what waits on the old model, not what the person queued on another", async () => {
	const { own, queue } = app();
	queue.push(waits("a", LUNA, "low"), waits("b", KEY, "low"));
	await own.answer(turn, { model: OPUS, reasoning: "high" }, true);
	expect(queue).toMatchObject([
		{ messageId: "a", modelId: OPUS, variant: "high" },
		{ messageId: "b", modelId: KEY, variant: "low" },
	]);
});

it("what ytimesy sends next follows the change; what the person sends ends it", async () => {
	const { own } = app();
	expect(own.applied(wake())).toEqual(wake());
	await own.answer(turn, { model: OPUS, reasoning: "high" }, true);
	expect(own.applied(wake())).toMatchObject({ modelId: OPUS, variant: "high" });
	// The Super agent's own pick of another model is a choice too.
	const picked = wake({ sentBy: "super-agent", modelId: KEY });
	expect(own.applied(picked)).toEqual(picked);
	await own.answer(turn, { model: OPUS, reasoning: "high" }, true);
	const mine = wake({ sentBy: "person", modelId: LUNA, variant: "low" });
	expect(own.applied(mine)).toEqual(mine);
	expect(own.applied(wake())).toEqual(wake());
});

it("asks about a key, and takes only the stored yes of the person", async () => {
	const { own, items, noteModel } = app();
	expect(await own.answer(turn, { model: KEY }, true)).toMatchObject({
		asked: true,
		paidModel: { id: KEY },
	});
	expect(noteModel).not.toHaveBeenCalled();
	items.chat?.push(
		{ kind: "userQuestion", id: "c", ...paidModelQuestion(keyModel) },
		person(`Paid model: ${paidModelYes(keyModel)}`),
	);
	expect(await own.answer(turn, { model: KEY }, true)).toMatchObject({
		changed: true,
	});
});

it("asks nothing when the person turned that off, and asks when it cannot be read", async () => {
	const off = app({ ask: async () => false });
	expect(await off.own.answer(turn, { model: KEY }, true)).toMatchObject({
		changed: true,
	});
	const unread = app({
		ask: async () => {
			throw new Error("offline");
		},
	});
	expect(await unread.own.answer(turn, { model: KEY }, true)).toMatchObject({
		asked: true,
	});
});

it("a helper changes its own next round, and leaves its lead alone", async () => {
	const { own, helpers, noteModel, submit } = app();
	const its = { ...turn, session_id: "helper" };
	expect(
		await own.answer(
			its,
			{ model: OPUS, reasoning: "high", continue: true },
			true,
		),
	).toMatchObject({ changed: true });
	expect(helpers.get("helper")).toMatchObject({
		listedModelId: OPUS,
		budget: { steps: 9, reasoning: "high" },
	});
	expect(noteModel).not.toHaveBeenCalled();
	expect(submit).not.toHaveBeenCalled();
	expect(await own.answer(its, { model: KEY }, true)).toMatchObject({
		changed: false,
		error: expect.stringContaining("main agent"),
	});
});

it("Stop drops the turn the agent queued for itself, and nothing else", async () => {
	const { own, queue } = app();
	queue.push(waits("mine", KEY));
	await own.answer(turn, { model: OPUS, continue: true }, true);
	expect(queue).toHaveLength(2);
	own.stopped("chat");
	expect(queue.map((entry) => entry.messageId)).toEqual(["mine"]);
});

it("stays on the model a used-up subscription moved the chat to", () => {
	const { own, queue, helpers, noteModel } = app();
	queue.push(waits("a", LUNA, "low"), waits("b", KEY, "low"));
	const change = {
		modelId: OPUS,
		harness: "api" as const,
		label: "Opus",
		reasoning: "high",
		at: 1,
	};
	own.moved(turn, change);
	expect(noteModel).toHaveBeenCalledWith("chat", OPUS);
	expect(queue.map((entry) => entry.modelId)).toEqual([OPUS, KEY]);
	expect(own.applied(wake())).toMatchObject({ modelId: OPUS, variant: "high" });
	// A helper's next round runs there too.
	own.moved({ ...turn, session_id: "helper" }, change);
	expect(helpers.get("helper")).toMatchObject({
		listedModelId: OPUS,
		budget: { reasoning: "high" },
	});
});
