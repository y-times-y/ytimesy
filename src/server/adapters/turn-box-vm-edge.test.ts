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

describe("the Freestyle-full switch for load users", () => {
	const previous = process.env.YTIMESY_LOAD_FREESTYLE_REFUSE;
	const restore = () => {
		if (previous === undefined)
			delete process.env.YTIMESY_LOAD_FREESTYLE_REFUSE;
		else process.env.YTIMESY_LOAD_FREESTYLE_REFUSE = previous;
	};

	it("refuses a load user's workspace the way Freestyle's account limit does, so the box hands the turn to its object", async () => {
		process.env.YTIMESY_LOAD_FREESTYLE_REFUSE = "on";
		try {
			const failure = await ops()
				.prepare(
					{
						user_id: "ytimesy-load-801",
						session_id: "chat-1",
					} as unknown as ApiTurn,
					undefined,
				)
				.catch((error: unknown) => error as Error & { detail?: string });
			expect(failure).toBeInstanceOf(Error);
			expect((failure as Error).name).toBe("WorkspaceProvisionError");
			expect((failure as { detail?: string }).detail).toMatch(
				/FreestyleApiError 429 LIMIT_EXCEEDED .*Account resource limit exceeded/,
			);
		} finally {
			restore();
		}
	});

	it("does nothing for a real user, or with the setting off", async () => {
		mocks.owner = null;
		process.env.YTIMESY_LOAD_FREESTYLE_REFUSE = "on";
		try {
			await expect(ops().prepare(TURN, undefined)).rejects.toThrow(
				"Task no longer exists.",
			);
			process.env.YTIMESY_LOAD_FREESTYLE_REFUSE = "off";
			await expect(
				ops().prepare(
					{
						user_id: "ytimesy-load-801",
						session_id: "chat-1",
					} as unknown as ApiTurn,
					undefined,
				),
			).rejects.toThrow("Task no longer exists.");
		} finally {
			restore();
		}
	});
});
