import { beforeEach, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { sendApiWorkspaceTask } from "#/server/services/api-workspace-session";

const connectionId = "0f8fad5b-d9cb-469f-a165-70867728950e";
const routeId = `api/${connectionId}/gpt-test`;
const fake = vi.hoisted(() => ({
	owner: vi.fn(),
	previous: vi.fn(async (): Promise<unknown[] | null> => null),
	enqueue: vi.fn(async () => {}),
	holding: vi.fn(async (): Promise<string | null> => null),
	open: vi.fn(),
	commitBranch: vi.fn(async (): Promise<unknown> => undefined),
}));
vi.mock("#/server/adapters/agent-sessions", () => {
	const page = async (user: string, id: string) => {
		const chat = (await (
			fake.owner.getMockImplementation() ?? (async () => null)
		)(user, id)) as { items?: unknown } | null;
		return (
			chat && {
				...chat,
				items: Array.isArray(chat.items) ? chat.items : [],
				hasOlderItems: false,
				pageFound: true,
			}
		);
	};
	return {
		agentSessionForOwner: fake.owner,
		agentSessionMetadataForOwner: async (user: string, id: string) => {
			const chat = (await (
				fake.owner.getMockImplementation() ?? (async () => null)
			)(user, id)) as { items?: unknown } | null;
			return chat && { ...chat, items: null };
		},
		sessionHoldsUserMessage: async (
			user: string,
			id: string,
			messageId?: string,
		) => {
			const chat = (await (
				fake.owner.getMockImplementation() ?? (async () => null)
			)(user, id)) as { items?: unknown } | null;
			return (Array.isArray(chat?.items) ? chat.items : []).some(
				(item: { kind?: string; id?: string }) =>
					item.kind === "userMessage" && (!messageId || item.id === messageId),
			);
		},
		agentSessionPageForOwner: page,
		openPageForOwner: page,
		chatHoldingSend: fake.holding,
		releasingChatClaimOnFailure: (
			_user: string,
			_session: string,
			_text: string,
			send: () => Promise<unknown>,
		) => send(),
		titleUntitledAgentSession: vi.fn(async () => undefined),
	};
});
vi.mock("#/server/adapters/thread-model", () => ({
	threadModelSettings: vi.fn(async () => null),
}));
vi.mock("#/server/adapters/api-turns", () => ({
	enqueueApiTurn: fake.enqueue,
	inheritedApiTurnSettings: vi.fn(async () => ({})),
	previousTurnMessages: fake.previous,
	previousTurnHistory: async (...args: unknown[]) => {
		const messages = await fake.previous(...(args as []));
		return messages ? { messages } : null;
	},
	TurnBaseChanged: class TurnBaseChanged extends Error {},
}));
vi.mock("#/server/adapters/model-connections", () => ({
	listModelConnections: vi.fn(async () => []),
	loadModelConnection: vi.fn(async () => ({
		id: connectionId,
		revision: "r1",
		provider: "openai",
	})),
}));
vi.mock("#/server/services/model-connections", () => ({
	availableApiModelRoutes: vi.fn(async () => [{ id: routeId, label: "Test" }]),
}));
vi.mock("#/server/services/message-attachments", () => ({
	storeMessageAttachments: vi.fn(async () => []),
}));
vi.mock("#/server/services/agent-session-machine", () => ({
	openAgentSession: fake.open,
}));
vi.mock("#/server/services/session-branch", () => ({
	commitChatBranchForSubmission: fake.commitBranch,
}));
vi.mock("#/server/services/cancel-server-turn", () => ({
	cancelServerTurn: vi.fn(),
}));

const sent: SessionItem[] = [
	{
		kind: "userMessage",
		id: "6ba7b810-9dad-11d1-80b4-00c04fd430c8" as SessionItem["id"],
		text: "continue",
	},
	{ kind: "agentMessage", id: "a1" as SessionItem["id"], text: "Done." },
];
const scope = { userId: "u1", projectId: "p1", sessionId: "s1" };

beforeEach(() => {
	fake.enqueue.mockClear();
	fake.holding.mockReset().mockResolvedValue(null);
	fake.open.mockReset();
	fake.commitBranch.mockReset().mockResolvedValue(undefined);
	fake.owner.mockResolvedValue({
		id: "s1",
		projectId: "p1",
		items: sent,
		turnStatus: "completed",
		harness: "api",
	});
});

it("queues the same words sent again as a new message", async () => {
	await sendApiWorkspaceTask(scope, {
		text: "continue",
		modelId: routeId,
		idempotencyKey: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
	});
	expect(fake.enqueue).toHaveBeenCalledOnce();
	const [{ items }] = fake.enqueue.mock.calls[0] as unknown as [
		{ items: SessionItem[] },
	];
	expect(
		items.filter((item) => item.kind === "userMessage").map((item) => item.id),
	).toEqual([
		"6ba7b810-9dad-11d1-80b4-00c04fd430c8",
		"7c9e6679-7425-40de-944b-e07fc1f90ae7",
	]);
});

it("does not queue a replayed send twice", async () => {
	await sendApiWorkspaceTask(scope, {
		text: "continue",
		modelId: routeId,
		idempotencyKey: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
	});
	expect(fake.enqueue).not.toHaveBeenCalled();
});

it("lands a resent first message in the chat it already opened", async () => {
	fake.holding.mockResolvedValue("s1");
	const view = await sendApiWorkspaceTask(
		{ userId: "u1", projectId: "p1" },
		{
			text: "continue",
			modelId: routeId,
			idempotencyKey: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
		},
	);
	expect(fake.holding).toHaveBeenCalledWith(
		"u1",
		"p1",
		"6ba7b810-9dad-11d1-80b4-00c04fd430c8",
	);
	expect(fake.open).not.toHaveBeenCalled();
	expect(fake.commitBranch).not.toHaveBeenCalled();
	expect(fake.enqueue).not.toHaveBeenCalled();
	expect(view.agentSessionId).toBe("s1");
});

it("opens a chat for a first message that never landed, committing its branch first", async () => {
	const opened = {
		id: "s1",
		projectId: "p1",
		items: [],
		turnStatus: "idle",
		harness: "api",
	};
	fake.open.mockResolvedValue(opened);
	fake.owner.mockClear();
	fake.commitBranch.mockImplementation(async () => {
		expect(fake.enqueue).not.toHaveBeenCalled();
		return opened;
	});
	await sendApiWorkspaceTask(
		{ userId: "u1", projectId: "p1" },
		{
			text: "start",
			modelId: routeId,
			idempotencyKey: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
		},
	);
	expect(fake.open).toHaveBeenCalledOnce();
	expect(fake.commitBranch).toHaveBeenCalledWith({
		userId: "u1",
		projectId: "p1",
		sessionId: "s1",
		text: "start",
		session: opened,
	});
	expect(fake.enqueue).toHaveBeenCalledOnce();
	// The send continued from the commit's row and answers with it.
	expect(fake.owner).not.toHaveBeenCalled();
});

it("answers a send with the committed chat, reading the chat once", async () => {
	fake.owner.mockClear();
	const view = await sendApiWorkspaceTask(scope, {
		text: "continue",
		modelId: routeId,
		idempotencyKey: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
	});
	expect(fake.owner).toHaveBeenCalledOnce();
	expect(fake.enqueue).toHaveBeenCalledOnce();
	const [{ items }] = fake.enqueue.mock.calls[0] as unknown as [
		{ items: SessionItem[] },
	];
	expect(view).toMatchObject({
		agentSessionId: "s1",
		turnStatus: "running",
		listedModelId: routeId,
		items,
	});
});

it("with the model history to continue, appends the message without reading the transcript", async () => {
	fake.owner.mockClear();
	fake.enqueue.mockClear();
	fake.previous.mockResolvedValueOnce([{ role: "user", content: "earlier" }]);
	const view = await sendApiWorkspaceTask(scope, {
		text: "next step",
		modelId: routeId,
		idempotencyKey: "9b2f3c4d-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
	});
	// No whole-transcript read: only the chat's row, an index lookup and a page.
	expect(fake.owner).not.toHaveBeenCalled();
	expect(fake.enqueue).toHaveBeenCalledWith(
		expect.objectContaining({
			items: [],
			appendItems: [
				expect.objectContaining({
					kind: "userMessage",
					id: "9b2f3c4d-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
					text: "next step",
				}),
			],
		}),
	);
	expect(view).toMatchObject({ agentSessionId: "s1", turnStatus: "running" });
});
