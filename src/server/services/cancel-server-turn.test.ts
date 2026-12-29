import { expect, it, vi } from "vitest";
import { ApiTurnCancelled } from "#/domain/api-turn-failure";

const mocks = vi.hoisted(() => ({
	cancel: vi.fn(),
	coordinate: vi.fn(),
	helpers: vi.fn(),
}));
vi.mock("../adapters/agent-sessions", async (original) => ({
	...(await original<object>()),
	descendantAgentSessionMetadata: mocks.helpers,
}));
vi.mock("../adapters/api-turns", () => ({ cancelApiTurn: mocks.cancel }));
vi.mock("../adapters/server-peer-inbox", async (original) => ({
	...(await original<object>()),
	dropMessagesToStoppedHelpers: async () => {},
}));
vi.mock("../adapters/conversation-turn-control", () => ({
	coordinateConversationTurn: mocks.coordinate,
}));

import { stopApiWorkspaceTask } from "./api-workspace-session";
import { cancelServerTurn } from "./cancel-server-turn";
import { stopSubscriptionTask } from "./codex-subscription-session";
import { registerLiveTurn } from "./live-turn-abort";

it("aborts a turn running in this process before delivering the stop elsewhere", async () => {
	const order: string[] = [];
	mocks.cancel.mockResolvedValue([{ id: "turn", lease_id: "lease" }]);
	mocks.coordinate.mockImplementation(async () => {
		order.push("coordinator");
		return true;
	});
	const forget = registerLiveTurn("turn", (reason) => {
		expect(reason).toBeInstanceOf(ApiTurnCancelled);
		order.push("aborted");
	});
	try {
		await cancelServerTurn("owner", "chat");
		expect(order).toEqual(["aborted", "coordinator"]);
		expect(mocks.coordinate).toHaveBeenCalledWith("cancel", {
			userId: "owner",
			sessionId: "chat",
			turnId: "turn",
			leaseId: "lease",
		});
	} finally {
		forget();
	}
});

it.each([
	["an API key", stopApiWorkspaceTask],
	["a ChatGPT plan", stopSubscriptionTask],
])(
	"Stop on a chat with %s stops its working helpers too",
	async (_name, stop) => {
		mocks.cancel.mockReset().mockResolvedValue([]);
		mocks.helpers.mockResolvedValue([
			{ id: "working", agentRole: "writer", turnStatus: "running" },
			{ id: "done", agentRole: "writer", turnStatus: "completed" },
			{ id: "side-chat", agentRole: null, turnStatus: "running" },
		]);
		await stop({ userId: "owner", sessionId: "chat" } as never);
		expect(mocks.cancel.mock.calls).toEqual([
			["owner", "chat"],
			["owner", "working"],
		]);
	},
);
