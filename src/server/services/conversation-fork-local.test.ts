import { beforeEach, expect, it, vi } from "vitest";
import { FORK_OF_LOCAL_CHAT_REFUSAL } from "#/domain/conversation-fork";
import { RecoveryRefused } from "#/domain/conversation-recovery-failure";
import { REMOTE_STARTS_REFUSAL } from "#/domain/remote-starts";
import { planConversationFork } from "./conversation-recovery";

const mocks = vi.hoisted(() => ({
	source: vi.fn(),
	placementAllowed: vi.fn(),
}));
vi.mock("../adapters/remote-start-check", () => ({
	assertRemotePlacementAllowed: mocks.placementAllowed,
}));
vi.mock("../adapters/conversation-fork", () => ({
	forkSourcePlacement: mocks.source,
	conversationForkJournal: vi.fn(),
	bindConversationForkVm: vi.fn(),
	failConversationFork: vi.fn(),
	openConversationForkJournal: vi.fn(),
	retryConversationForkJournal: vi.fn(),
}));
vi.mock("../adapters/agent-sessions", () => ({
	agentSessionMetadataForOwner: async () => ({
		id: "source",
		providerRef: "vm-source",
		projectId: "p1",
		turnStatus: "idle",
		title: "t",
	}),
	agentSessionItemsOfKindsForOwner: async () => new Map(),
	projectBranchHeldByOtherSession: vi.fn(),
}));
vi.mock("../adapters/conversation-recovery", () => ({
	conversationPoint: async () => ({ code: { cwd: "/x", head: "abc" } }),
	conversationPointState: vi.fn(),
	laterConversationCode: vi.fn(),
	saveRecoveredConversation: vi.fn(),
}));
vi.mock("../adapters/project-machine-size", () => ({
	projectMachineSize: async () => undefined,
}));
vi.mock("../adapters/training-consent", () => ({
	withdrawTrainingForChat: vi.fn(),
}));

const input = {
	projectId: "p1",
	sessionId: "source",
	messageId: "m1",
	mode: "fork",
} as never;
const machines = new Proxy(
	{},
	{
		get() {
			throw new Error("a local fork must not touch a machine");
		},
	},
) as never;

beforeEach(() => {
	mocks.source.mockReset();
	mocks.placementAllowed.mockReset().mockResolvedValue(undefined);
});

it("a fork of a chat on a computer follows it and copies no VM", async () => {
	mocks.source.mockResolvedValue({
		executionPlace: "device",
		deviceId: "d1",
		folder: "/work/app",
		everRanOnDevice: true,
		deviceAvailable: true,
	});
	const fork = await planConversationFork(machines, "u1", input);
	expect(fork.placement).toEqual({
		kind: "device",
		deviceId: "d1",
		folder: "/work/app",
	});
	expect(fork.journal).toBeNull();
});

it("refuses a fork of a cloud chat that once ran on a computer", async () => {
	mocks.source.mockResolvedValue({
		executionPlace: "cloud",
		deviceId: null,
		folder: null,
		everRanOnDevice: true,
		deviceAvailable: false,
	});
	const refusal = await planConversationFork(machines, "u1", input).catch(
		(error: unknown) => error,
	);
	expect(refusal).toBeInstanceOf(RecoveryRefused);
	expect((refusal as Error).message).toBe(FORK_OF_LOCAL_CHAT_REFUSAL);
});

const onComputer = {
	executionPlace: "device",
	deviceId: "d1",
	folder: "/work/app",
	everRanOnDevice: true,
	deviceAvailable: true,
};

it("refuses a fork of a chat on a computer when that computer does not accept remote starts and the caller is not it", async () => {
	mocks.source.mockResolvedValue(onComputer);
	mocks.placementAllowed.mockRejectedValue(new Error(REMOTE_STARTS_REFUSAL));
	const refusal = await planConversationFork(machines, "u1", input).catch(
		(error: unknown) => error,
	);
	expect(refusal).toBeInstanceOf(RecoveryRefused);
	expect((refusal as Error).message).toBe(REMOTE_STARTS_REFUSAL);
	expect(mocks.placementAllowed).toHaveBeenCalledWith("u1", "d1");
});

it("a fork of a cloud chat makes no remote placement check", async () => {
	mocks.source.mockResolvedValue({
		executionPlace: "cloud",
		deviceId: null,
		folder: null,
		everRanOnDevice: false,
		deviceAvailable: false,
	});
	await planConversationFork(machines, "u1", input).catch(() => undefined);
	expect(mocks.placementAllowed).not.toHaveBeenCalled();
});
