import { beforeEach, expect, it, vi } from "vitest";
import { insertAgentSession } from "./agent-sessions";

const mocks = vi.hoisted(() => ({ query: vi.fn(), take: vi.fn() }));
vi.mock("./database", () => ({ database: () => ({ query: mocks.query }) }));
vi.mock("./chat-creation-rate", () => ({ takeNewChatSlot: mocks.take }));
vi.mock("./analytics", () => ({ captureServerAnalytics: vi.fn() }));

const base = {
	userId: "alice",
	projectId: "00000000-0000-4000-8000-000000000001",
	workspaceId: "00000000-0000-4000-8000-000000000002",
	harness: "codex" as never,
};

beforeEach(() => {
	mocks.query.mockReset().mockRejectedValue(new Error("stop after the insert"));
	mocks.take.mockReset().mockResolvedValue(undefined);
});

it("creates nothing when a new root chat is refused", async () => {
	mocks.take.mockRejectedValue(
		new Error("Too many new chats. Try again in 5 seconds."),
	);
	await expect(insertAgentSession(base)).rejects.toThrow(
		"Try again in 5 seconds",
	);
	expect(mocks.take).toHaveBeenCalledWith("alice");
	expect(mocks.query).not.toHaveBeenCalled();
});

it("does not count a helper chat the agent starts itself", async () => {
	await expect(
		insertAgentSession({
			...base,
			parentSessionId: "00000000-0000-4000-8000-000000000003",
		}),
	).rejects.toThrow("stop after the insert");
	expect(mocks.take).not.toHaveBeenCalled();
	expect(mocks.query).toHaveBeenCalledOnce();
});
