import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiTurn } from "./api-turns";

const mocks = vi.hoisted(() => ({
	owner: null as null | Record<string, unknown>,
	planNewChat: vi.fn(),
	loadCheckout: vi.fn(),
}));
vi.mock("./agent-sessions", async (original) => ({
	...(await original<typeof import("./agent-sessions")>()),
	agentSessionMetadataForOwner: async () => mocks.owner,
}));
vi.mock("../services/api-turn-workspace", async (original) => ({
	...(await original<typeof import("../services/api-turn-workspace")>()),
	planNewChat: mocks.planNewChat,
}));
vi.mock("../services/project-workspace", async (original) => ({
	...(await original<typeof import("../services/project-workspace")>()),
	loadTenantProjectCheckout: mocks.loadCheckout,
}));

import { createTurnBoxVmOps } from "./turn-box-vm-edge";

const TURN = { user_id: "user-1", session_id: "chat-1" } as unknown as ApiTurn;
const ops = () =>
	createTurnBoxVmOps(
		(run) => run(),
		{ USER_HUBS: undefined as never },
		{ machines: () => ({}) as never },
	);
const NONE = { pinnedBase: null, plannedDirectory: null, hooksFile: null };

beforeEach(() => {
	mocks.planNewChat.mockReset();
	mocks.loadCheckout.mockReset();
	mocks.owner = {
		userId: "user-1",
		id: "chat-1",
		projectId: "project-1",
		providerRef: null,
		parentSessionId: null,
	};
});

describe("vm/plan on the edge", () => {
	it("gives a chat that already has a machine nothing, and reads nothing", async () => {
		mocks.owner = { ...mocks.owner, providerRef: "vm-1" };
		expect(await ops().plan(TURN)).toEqual(NONE);
		expect(mocks.planNewChat).not.toHaveBeenCalled();
	});

	it("gives a subagent nothing", async () => {
		mocks.owner = { ...mocks.owner, parentSessionId: "parent" };
		expect(await ops().plan(TURN)).toEqual(NONE);
		expect(mocks.planNewChat).not.toHaveBeenCalled();
	});

	it("gives nothing when the chat is gone", async () => {
		mocks.owner = null;
		expect(await ops().plan(TURN)).toEqual(NONE);
	});

	it("reports the commit, path and hook file of a new chat", async () => {
		mocks.loadCheckout.mockReturnValue(Effect.succeed(null));
		mocks.planNewChat.mockReturnValue({
			pinnedBase: Promise.resolve("e".repeat(40)),
			plannedDirectory: Promise.resolve("/home/ubuntu/repo"),
			pinnedBaseFile: async () => ({ present: true, text: "{}" }),
		});
		expect(await ops().plan(TURN)).toEqual({
			pinnedBase: "e".repeat(40),
			plannedDirectory: "/home/ubuntu/repo",
			hooksFile: { present: true, text: "{}" },
		});
	});

	it("gives nothing when the commit cannot be known", async () => {
		mocks.loadCheckout.mockReturnValue(Effect.succeed(null));
		mocks.planNewChat.mockReturnValue({
			pinnedBase: Promise.resolve(null),
			plannedDirectory: Promise.resolve("/home/ubuntu/repo"),
			pinnedBaseFile: async () => null,
		});
		expect(await ops().plan(TURN)).toEqual(NONE);
	});
});
