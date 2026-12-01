import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceMachines } from "./workspace-machines";

const mocks = vi.hoisted(() => ({
	parent: vi.fn(),
	find: vi.fn(),
	insert: vi.fn(),
	saveSpec: vi.fn(),
	saveState: vi.fn(),
	remove: vi.fn(),
	queue: vi.fn(),
	send: vi.fn(),
	stop: vi.fn(),
	view: vi.fn(),
	store: vi.fn(),
	withQueued: vi.fn(async (session: unknown) => session),
	placement: vi.fn(),
	allowed: vi.fn(),
	follow: vi.fn(),
}));

vi.mock("../adapters/local-devices", () => ({
	chatPlacement: mocks.placement,
	assertLocalPlaceAllowed: mocks.allowed,
	followParentPlacement: mocks.follow,
}));

vi.mock("../adapters/agent-sessions", () => ({
	agentSessionMetadataForOwner: mocks.parent,
	agentSessionItemsOfKindsForOwner: async (
		user: string,
		ids: readonly string[],
		kinds: readonly string[],
	) => {
		const chat = (await mocks.parent(user, ids[0])) as {
			id: string;
			items?: { kind: string }[];
		} | null;
		return new Map(
			chat
				? [[chat.id, (chat.items ?? []).filter((i) => kinds.includes(i.kind))]]
				: [],
		);
	},
	sideChatForParent: mocks.find,
	insertAgentSession: mocks.insert,
	saveAgentTaskState: mocks.saveState,
	deleteAgentSessionForOwner: mocks.remove,
}));
vi.mock("../adapters/subagents", () => ({ saveSubagentSpec: mocks.saveSpec }));
vi.mock("../adapters/queued-user-messages", () => ({
	queueUserMessageWhileRunning: mocks.queue,
}));
vi.mock("./harness-workspace-session", () => ({
	sendHarnessWorkspaceTask: mocks.send,
	stopHarnessWorkspaceTurn: mocks.stop,
}));
vi.mock("./message-attachments", () => ({
	storeMessageAttachments: mocks.store,
}));
vi.mock("./queued-user-messages", () => ({
	publicSessionView: mocks.view,
	withQueuedMessages: mocks.withQueued,
}));

const { sendSideChatMessage } = await import("./side-chat");

const machines = {} as WorkspaceMachines;
const messageId = "11111111-1111-4111-8111-111111111111";
const parent = {
	id: "parent",
	userId: "owner",
	projectId: "project",
	workspaceId: "workspace",
	parentSessionId: null,
	turnStatus: "running",
	harness: "api",
	items: [{ kind: "agentMessage", id: "agent", text: "Editing auth.ts" }],
};

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.parent.mockResolvedValue(parent);
	mocks.withQueued.mockImplementation(async (session) => session);
	mocks.view.mockResolvedValue({
		agentSessionId: "side",
		items: [],
		turnStatus: "running",
	});
	mocks.send.mockReturnValue(
		Effect.succeed({
			agentSessionId: "side",
			items: [],
			turnStatus: "running",
		}),
	);
	mocks.queue.mockResolvedValue("queued");
	mocks.saveSpec.mockResolvedValue(undefined);
	mocks.saveState.mockResolvedValue(null);
	mocks.placement.mockResolvedValue({ place: "cloud" });
	mocks.allowed.mockResolvedValue(undefined);
	mocks.follow.mockResolvedValue(false);
});

const pasted = [
	{ name: "pasted-image-1.png", mediaType: "image/png", base64: "AQID" },
];

function send(
	text = "what is Main doing?",
	attachments?: typeof pasted,
	modelId = "model",
) {
	return sendSideChatMessage(machines, {
		userId: "owner",
		projectId: "project",
		parentSessionId: "parent",
		harnessId: "api",
		modelId,
		text,
		idempotencyKey: messageId,
		...(attachments ? { attachments } : {}),
	});
}

it("starts a side turn while Main is running and does not queue or stop Main", async () => {
	mocks.find.mockResolvedValue(null);
	mocks.insert.mockResolvedValue({
		id: "side",
		userId: "owner",
		turnStatus: "idle",
		parentSessionId: "parent",
	});
	await send();
	expect(mocks.stop).not.toHaveBeenCalled();
	expect(mocks.queue).not.toHaveBeenCalled();
	expect(mocks.send).toHaveBeenCalledTimes(1);
	const scope = mocks.send.mock.calls[0]?.[1];
	const body = mocks.send.mock.calls[0]?.[2];
	expect(scope.sessionId).toBe("side");
	expect(scope.sessionId).not.toBe("parent");
	expect(body.runtimeText).toContain("Editing auth.ts");
	expect(body.runtimeText).toContain("what is Main doing?");
	expect(body.text).toBe("what is Main doing?");
});

it("queues a follow-up on the side chat, not on Main's running turn", async () => {
	mocks.find.mockResolvedValue({
		id: "side",
		userId: "owner",
		turnStatus: "running",
		parentSessionId: "parent",
		agentBudget: { sideChat: true },
	});
	await send("keep going");
	expect(mocks.stop).not.toHaveBeenCalled();
	expect(mocks.send).not.toHaveBeenCalled();
	expect(mocks.queue).toHaveBeenCalledTimes(1);
	expect(mocks.queue.mock.calls[0]?.[0]).toBe("owner");
	expect(mocks.queue.mock.calls[0]?.[1]).toBe("side");
	expect(mocks.queue.mock.calls[0]?.[1]).not.toBe("parent");
	expect(mocks.queue.mock.calls[0]?.[2].message).toContain("Editing auth.ts");
	expect(mocks.queue.mock.calls[0]?.[2].item.text).toBe("keep going");
});
it("hands a pasted image to the side turn as an incoming attachment", async () => {
	mocks.find.mockResolvedValue(null);
	mocks.insert.mockResolvedValue({
		id: "side",
		userId: "owner",
		turnStatus: "idle",
		parentSessionId: "parent",
	});
	await send("see this", pasted);
	expect(mocks.send.mock.calls[0]?.[2].attachments).toEqual(pasted);
});

it("stores a pasted image once and queues it with the waiting side message", async () => {
	const stored = [
		{
			id: messageId,
			name: "pasted-image-1.png",
			mediaType: "image/png",
			size: 3,
		},
	];
	mocks.store.mockResolvedValue(stored);
	mocks.find.mockResolvedValue({
		id: "side",
		userId: "owner",
		turnStatus: "running",
		parentSessionId: "parent",
		agentBudget: { sideChat: true },
	});
	await send("see this", pasted);
	expect(mocks.store).toHaveBeenCalledWith("owner", "side", pasted);
	const queued = mocks.queue.mock.calls[0]?.[2];
	expect(queued.item.attachments).toEqual(stored);
	expect(queued.message).toContain("pasted-image-1.png");
});

describe("a side chat of a chat on a computer", () => {
	const onMac = {
		place: "device",
		deviceId: "mac",
		folder: "/Users/a/app",
	} as const;
	const localModel = "local/anthropic/claude-opus-5-5";
	const row = {
		id: "side",
		userId: "owner",
		turnStatus: "idle",
		parentSessionId: "parent",
	};

	it("takes the parent's computer and folder before its first turn is sent, on a model that computer offers", async () => {
		const order: string[] = [];
		mocks.placement.mockResolvedValue(onMac);
		mocks.find.mockResolvedValue(null);
		mocks.insert.mockResolvedValue(row);
		mocks.follow.mockImplementation(async () => {
			order.push("place");
			return true;
		});
		mocks.send.mockImplementation(() => {
			order.push("send");
			return Effect.succeed({
				agentSessionId: "side",
				items: [],
				turnStatus: "running",
			});
		});
		await send("what is Main doing?", undefined, localModel);
		expect(mocks.allowed).toHaveBeenCalledWith(
			"owner",
			{ deviceId: "mac", folder: "/Users/a/app" },
			localModel,
		);
		expect(mocks.follow).toHaveBeenCalledWith("owner", "side", "parent");
		expect(order).toEqual(["place", "send"]);
		expect(mocks.send.mock.calls[0]?.[2].modelId).toBe(localModel);
	});

	it("follows the parent again for a side chat that already exists", async () => {
		mocks.placement.mockResolvedValue(onMac);
		mocks.find.mockResolvedValue({
			...row,
			agentBudget: { sideChat: true },
		});
		await send("again", undefined, localModel);
		expect(mocks.follow).toHaveBeenCalledWith("owner", "side", "parent");
	});

	it("refuses a cloud model, creating nothing and sending nothing", async () => {
		mocks.placement.mockResolvedValue(onMac);
		await expect(send()).rejects.toThrow(
			"This chat runs on your computer: pick a model from This computer.",
		);
		expect(mocks.insert).not.toHaveBeenCalled();
		expect(mocks.send).not.toHaveBeenCalled();
		expect(mocks.queue).not.toHaveBeenCalled();
	});

	it("refuses when the computer is offline, without creating a side chat", async () => {
		mocks.placement.mockResolvedValue(onMac);
		mocks.allowed.mockRejectedValue(
			new Error(
				"Work Mac is offline. Open ytimesy there, or pick another place.",
			),
		);
		await expect(send("hi", undefined, localModel)).rejects.toThrow(
			"Work Mac is offline",
		);
		expect(mocks.insert).not.toHaveBeenCalled();
		expect(mocks.send).not.toHaveBeenCalled();
	});

	it("refuses a computer's model for a cloud chat", async () => {
		await expect(send("hi", undefined, localModel)).rejects.toThrow(
			"This chat runs in the cloud.",
		);
		expect(mocks.insert).not.toHaveBeenCalled();
		expect(mocks.follow).not.toHaveBeenCalled();
	});

	it("does not touch placement for a cloud chat's side chat", async () => {
		mocks.find.mockResolvedValue(null);
		mocks.insert.mockResolvedValue(row);
		await send();
		expect(mocks.allowed).not.toHaveBeenCalled();
		expect(mocks.send).toHaveBeenCalledTimes(1);
	});
});
