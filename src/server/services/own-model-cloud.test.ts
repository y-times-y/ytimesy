import { beforeEach, expect, it, vi } from "vitest";
import { paidModelQuestion, paidModelYes } from "#/domain/paid-model";

const mocks = vi.hoisted(() => ({
	metadata: vi.fn(),
	items: vi.fn(),
	ancestors: vi.fn(),
	models: vi.fn(),
	device: vi.fn(),
	preferences: vi.fn(),
	queue: vi.fn(),
	setThreadModel: vi.fn(),
	setHelperModel: vi.fn(),
	pending: vi.fn(),
}));
vi.mock("../adapters/agent-sessions", () => ({
	agentSessionMetadataForOwner: mocks.metadata,
	agentSessionItemsOfKindsForOwner: mocks.items,
}));
vi.mock("../adapters/subagents", () => ({
	subagentAncestors: mocks.ancestors,
}));
vi.mock("./y-squared-models", () => ({ ySquaredThreadModels: mocks.models }));
vi.mock("../adapters/local-devices", () => ({
	localDeviceOffer: mocks.device,
}));
vi.mock("../adapters/model-failover-preferences", () => ({
	loadModelFailoverPreferences: mocks.preferences,
}));
vi.mock("../adapters/queued-user-messages", () => ({
	queueUserMessageWhileRunning: mocks.queue,
}));
vi.mock("../adapters/thread-model", () => ({
	setThreadModel: mocks.setThreadModel,
	setHelperModel: mocks.setHelperModel,
	threadModelSettings: mocks.pending,
}));

import { answerCloudOwnModel } from "./own-model-cloud";

const model = (id: string, over = {}) => ({
	id,
	label: id,
	harness: "api",
	route: "My key",
	tier: null,
	reasoning: ["low", "high"],
	defaultReasoning: "low",
	speeds: [],
	usable: true,
	billing: "plan",
	...over,
});
const luna = model("gpt-6-luna", { harness: "codex" });
const opus = model("claude-code/opus");
const paid = model("api/c1/sol", { billing: "key", label: "Sol" });
const chat = {
	id: "chat",
	userId: "u",
	projectId: "p",
	parentSessionId: null,
	agentRole: null,
	agentBudget: null,
	listedModelId: luna.id,
};
const person = (text: string) => ({
	kind: "userMessage",
	id: text,
	text,
	sentBy: "person",
});
let stored: Record<string, unknown[]>;
beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	stored = { chat: [person("go")] };
	mocks.metadata.mockResolvedValue(chat);
	mocks.items.mockImplementation(async (_user, ids: string[]) => {
		return new Map(ids.map((id) => [id, stored[id] ?? []]));
	});
	mocks.models.mockResolvedValue({
		models: [luna, opus, paid, model("local/codex/x")],
		askBeforePaid: true,
	});
	mocks.pending.mockResolvedValue(null);
	mocks.setThreadModel.mockResolvedValue({ found: true, lineWritten: false });
	mocks.setHelperModel.mockResolvedValue(true);
	mocks.queue.mockResolvedValue("queued");
});
const answer = (request: object, over: object = {}) =>
	answerCloudOwnModel({
		userId: "u",
		sessionId: "chat",
		request,
		running: { reasoning: "low", speed: "fast", alternateContext: true },
		...over,
	});

it("a main agent's change goes the Super agent's way, and carries on in a hidden message", async () => {
	expect(
		await answer({ model: opus.id, reasoning: "high", continue: true }),
	).toMatchObject({ changed: true, endsTurn: true });
	expect(mocks.setThreadModel).toHaveBeenCalledWith(
		expect.objectContaining({
			sessionId: "chat",
			modelId: opus.id,
			harness: "api",
			variant: "high",
			movesOnly: luna.id,
		}),
	);
	// Another model may have neither the speed nor the window.
	expect(mocks.setThreadModel.mock.calls[0]?.[0]).not.toHaveProperty("speed");
	expect(mocks.queue).toHaveBeenCalledWith(
		"u",
		"chat",
		expect.objectContaining({
			modelId: opus.id,
			variant: "high",
			item: expect.objectContaining({
				sentBy: "wake",
				id: expect.stringMatching(/^own-model:/),
			}),
		}),
	);
});

it("a change of the level alone keeps the speed and the context window", async () => {
	await answer({ reasoning: "high", continue: true });
	expect(mocks.setThreadModel).toHaveBeenCalledWith(
		expect.objectContaining({
			modelId: luna.id,
			variant: "high",
			speed: "fast",
			alternateContext: true,
		}),
	);
	expect(mocks.queue.mock.calls[0]?.[2]).toMatchObject({
		fast: true,
		alternateContext: true,
	});
});

it("builds on a change made earlier in the same turn", async () => {
	mocks.pending.mockResolvedValue({ variant: "high" });
	expect(await answer({ reasoning: "high" })).toMatchObject({
		changed: false,
	});
});

it("asks about a paid model and runs it only after the stored yes", async () => {
	expect(await answer({ model: paid.id })).toMatchObject({ asked: true });
	expect(mocks.setThreadModel).not.toHaveBeenCalled();
	stored.chat = [
		person("go"),
		{ kind: "userQuestion", id: "c", ...paidModelQuestion(paid as never) },
		person(`Paid model: ${paidModelYes(paid as never)}`),
	];
	expect(await answer({ model: paid.id })).toMatchObject({ changed: true });
});

it("a computer's chat gets only that computer's models", async () => {
	mocks.metadata.mockResolvedValue({ ...chat, listedModelId: "local/codex/x" });
	mocks.device.mockResolvedValue({ capabilities: null });
	mocks.preferences.mockRejectedValue(new Error("down"));
	expect(await answer({ model: opus.id }, { deviceId: "mac" })).toMatchObject({
		changed: false,
	});
	expect(mocks.models).not.toHaveBeenCalled();
});

it("a helper changes its own next round, on its lead's chat's yes only", async () => {
	mocks.metadata.mockResolvedValue({
		...chat,
		id: "helper",
		parentSessionId: "chat",
		agentRole: "researcher",
		agentBudget: { steps: 1, reasoning: "low" },
	});
	mocks.ancestors.mockResolvedValue([{ id: "chat" }]);
	const own = { sessionId: "helper" };
	expect(
		await answer({ model: opus.id, reasoning: "high" }, own),
	).toMatchObject({ changed: true });
	expect(mocks.setHelperModel).toHaveBeenCalledWith({
		userId: "u",
		helperId: "helper",
		fromModelId: luna.id,
		modelId: opus.id,
		harness: "api",
		reasoning: "high",
	});
	expect(mocks.setThreadModel).not.toHaveBeenCalled();
	expect(await answer({ model: paid.id }, own)).toMatchObject({
		changed: false,
		error: expect.stringContaining("main agent"),
	});
});

it("leaves a side chat and a checker alone", async () => {
	for (const over of [
		{
			parentSessionId: "x",
			agentRole: "writer",
			agentBudget: { sideChat: true },
		},
		{ parentSessionId: "x", agentRole: "checker" },
	]) {
		mocks.metadata.mockResolvedValue({ ...chat, ...over });
		expect(await answer({ model: opus.id })).toMatchObject({ changed: false });
	}
	expect(mocks.setThreadModel).not.toHaveBeenCalled();
	expect(mocks.setHelperModel).not.toHaveBeenCalled();
});
