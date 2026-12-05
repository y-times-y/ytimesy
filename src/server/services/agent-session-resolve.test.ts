import { STORAGE_FULL_MESSAGE } from "../adapters/freestyle/storage-guard";
import { beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceMachines } from "./workspace-machines";

const mocks = vi.hoisted(() => ({
	workspace: vi.fn(),
	session: vi.fn(),
	list: vi.fn(),
	insert: vi.fn(),
	reusable: vi.fn(),
	blockItems: vi.fn(async () => new Map<string, unknown[]>()),
	prewarmed: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
	finishPrewarm: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock("../adapters/machine-prewarm", () => ({
	prewarmedMachine: mocks.prewarmed,
	finishMachinePrewarm: mocks.finishPrewarm,
}));
vi.mock("#/server/adapters/workspaces", () => ({
	workspaceForProject: mocks.workspace,
	saveTemplateSnapshot: vi.fn(),
}));
vi.mock("#/server/adapters/agent-sessions", () => ({
	agentSessionForOwner: mocks.session,
	agentSessionMetadataForOwner: mocks.session,
	listAgentSessions: mocks.list,
	latestAgentSessionMetadata: async (userId: string, projectId: string) =>
		(await mocks.list(userId, projectId))[0] ?? null,
	insertAgentSession: mocks.insert,
	reusableEmptyChat: mocks.reusable,
	childAgentSession: vi.fn(),
	deleteAgentSessionForOwner: vi.fn(),
	descendantAgentSessionMetadata: vi.fn(),
	listedModelBlockItemsForOwner: mocks.blockItems,
	providerRefsHeldOutside: vi.fn(),
	saveAgentSessionProviderRef: vi.fn(async () => undefined),
	selectAgentSessionHarness: vi.fn(),
}));
vi.mock("../adapters/checkpoints/storage", async (importOriginal) => ({
	...(await importOriginal<object>()),
	checkpointStorageConfigured: () => false,
}));
vi.mock("#/domain/project-workspace", () => ({
	workspaceEnvironmentIsReady: () => true,
}));
vi.mock("../adapters/conversation-fork", () => ({
	conversationForkPending: async () => false,
}));
vi.mock("#/server/adapters/project-machine-size", () => ({
	projectMachineSize: async () => undefined,
}));
vi.mock("./environment-services", () => ({
	startEnvironmentServices: async (
		machines: Pick<WorkspaceMachines, "exec" | "writeTextFile">,
		vm: never,
	) => {
		await machines.exec(vm, "start services", 60_000);
		await machines.writeTextFile(vm, "/report", "services started");
	},
}));

const { bindAgentSessionMachine, openAgentSession, peekAgentSessionMachine } =
	await import("./agent-session-machine");
const { cancellableMachines } = await import("./machine-call-signal");

const chat = {
	id: "chat",
	userId: "owner",
	projectId: "project",
	harness: "api",
	providerRef: "vm-1",
	parentSessionId: null,
	listedModelId: null,
	items: [],
};
beforeEach(() => {
	mocks.workspace.mockReset().mockResolvedValue({
		id: "workspace",
		providerRef: "template",
		templateSnapshotId: "snap",
	});
	mocks.session.mockReset().mockResolvedValue(chat);
	mocks.list.mockReset().mockResolvedValue([chat]);
	mocks.insert.mockReset().mockImplementation(async (input) => ({
		...chat,
		id: "new",
		providerRef: null,
		listedModelId: input.listedModelId,
	}));
	mocks.reusable.mockReset().mockResolvedValue(null);
});

it("binds a named chat from its own row, never the project's chat list", async () => {
	const ensureRunning = vi.fn(async () => {});
	const bound = await bindAgentSessionMachine(
		{
			restoreRetainedSession: async () => "vm-1",
			ensureRunning,
		} as never,
		{
			userId: "owner",
			projectId: "project",
			harness: "api",
			sessionId: "chat",
		},
	);
	expect(bound.providerRef).toBe("vm-1");
	expect(mocks.session).toHaveBeenCalledWith("owner", "chat");
	expect(mocks.list).not.toHaveBeenCalled();
});

it("still refuses a named chat that is missing or in another project", async () => {
	const machines = { ensureRunning: vi.fn() } as never;
	const input = {
		userId: "owner",
		projectId: "project",
		harness: "api",
		sessionId: "chat",
	} as const;
	mocks.session.mockResolvedValueOnce(null);
	await expect(bindAgentSessionMachine(machines, input)).rejects.toThrow(
		"Agent session is not available.",
	);
	mocks.session.mockResolvedValueOnce({ ...chat, projectId: "other" });
	await expect(bindAgentSessionMachine(machines, input)).rejects.toThrow(
		"Agent session is not in this project.",
	);
});

it("reads the chat list for the model a new chat inherits", async () => {
	mocks.list.mockResolvedValue([
		{ ...chat, listedModelId: "api/connection/model" },
	]);
	await openAgentSession({
		userId: "owner",
		projectId: "project",
		harness: "api",
	});
	expect(mocks.list).toHaveBeenCalledOnce();
	expect(mocks.insert).toHaveBeenCalledWith(
		expect.objectContaining({ listedModelId: "api/connection/model" }),
	);
});

it("skips a model the provider blocked, reading only the rows that say so", async () => {
	mocks.list.mockResolvedValue([
		{ ...chat, id: "blocked", listedModelId: "api/connection/blocked" },
		{ ...chat, id: "other-runtime", harness: "codex", listedModelId: "gpt" },
		{ ...chat, id: "fine", listedModelId: "api/connection/fine" },
	]);
	mocks.blockItems.mockResolvedValueOnce(
		new Map([
			[
				"blocked",
				[
					{
						kind: "error",
						message: "[user_blocked] access has been restricted",
					},
				],
			],
		]),
	);
	await openAgentSession({
		userId: "owner",
		projectId: "project",
		harness: "api",
	});
	// Only the chats on this runtime that name a model; no transcript is read.
	expect(mocks.blockItems).toHaveBeenCalledWith("owner", ["blocked", "fine"]);
	expect(mocks.insert).toHaveBeenCalledWith(
		expect.objectContaining({ listedModelId: "api/connection/fine" }),
	);
});

it("peeks a named chat by id and the latest chat from the list", async () => {
	expect(
		await peekAgentSessionMachine({
			userId: "owner",
			projectId: "project",
			sessionId: "chat",
		}),
	).toEqual({ session: chat, providerRef: "vm-1" });
	expect(mocks.list).not.toHaveBeenCalled();
	expect(
		(await peekAgentSessionMachine({ userId: "owner", projectId: "project" }))
			.session,
	).toBe(chat);
	expect(mocks.list).toHaveBeenCalledOnce();
});

it("starts a fresh copy's saved services to the end even if the turn stops", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	let releaseServices = () => {};
	const servicesStarted = new Promise<void>((resolve) => {
		releaseServices = resolve;
	});
	const writeTextFile = vi.fn(async () => {});
	const raw = {
		provisionSession: vi.fn(async () => "vm-new"),
		exec: vi.fn(async (_vm: unknown, command: string) => {
			// The services' start answers only after the user's Stop.
			if (command === "start services") await servicesStarted;
			return { exitCode: 0, stdout: "", stderr: "" };
		}),
		writeTextFile,
	};
	const turn = new AbortController();
	const bound = await bindAgentSessionMachine(
		cancellableMachines(raw as unknown as WorkspaceMachines, turn.signal),
		{
			userId: "owner",
			projectId: "project",
			harness: "api",
			sessionId: "chat",
		},
	);
	expect(bound.providerRef).toBe("vm-new");
	turn.abort(new Error("Stopped"));
	releaseServices();
	await vi.waitFor(() =>
		expect(writeTextFile).toHaveBeenCalledWith(
			"vm-new",
			"/report",
			"services started",
		),
	);
});

it("replaces a retained VM that the provider deleted instead of failing the turn", async () => {
	const gone = Object.assign(new Error("not found"), {
		name: "WorkspaceProvisionError",
		detail: "FreestyleApiError 404 NOT_FOUND /v5/vms/vm-1: not found: vm vm-1",
	});
	const provisioned: string[] = [];
	const machines = {
		restoreRetainedSession: async () => "vm-1",
		ensureRunning: async (id: string) => {
			if (id === "vm-1") throw gone;
		},
		snapshotEnvironment: async () => "snap",
		provisionSession: async (slug: string) => {
			provisioned.push(slug);
			return "vm-new";
		},
		rebindRetainedSession: async () => {},
		exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
		writeTextFile: async () => {},
	};
	const bound = await bindAgentSessionMachine(machines as never, {
		userId: "owner",
		projectId: "project",
		harness: "api",
		sessionId: "chat",
	});
	expect(bound.providerRef).toBe("vm-new");
	expect(provisioned).toHaveLength(1);
});

it("puts a new chat's machine where placement says, skipping the Freestyle copy", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	const provisionSession = vi.fn(async () => "vm-freestyle");
	const placeNewMachine = vi.fn(async () => ({
		providerRef: "ytimesy-ag-ec2",
	}));
	const bound = await bindAgentSessionMachine({ provisionSession } as never, {
		userId: "owner",
		projectId: "project",
		harness: "api",
		sessionId: "chat",
		placeNewMachine,
	});
	expect(bound.providerRef).toBe("ytimesy-ag-ec2");
	expect(bound.session.machineProvider).toBe("ec2");
	expect(provisionSession).not.toHaveBeenCalled();
	expect(placeNewMachine).toHaveBeenCalledWith(
		expect.objectContaining({
			id: "chat",
			userId: "owner",
			projectId: "project",
		}),
	);
});

it("copies onto Freestyle as before when placement leaves it there", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	const machines = {
		provisionSession: vi.fn(async () => "vm-new"),
		exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
		writeTextFile: async () => {},
	};
	const bound = await bindAgentSessionMachine(machines as never, {
		userId: "owner",
		projectId: "project",
		harness: "api",
		sessionId: "chat",
		placeNewMachine: async () => null,
	});
	expect(bound.providerRef).toBe("vm-new");
	expect(machines.provisionSession).toHaveBeenCalledOnce();
});

it("moves a new chat to EC2 when Freestyle refuses its machine because the disk is nearly full", async () => {
	// 2026-12-05 (stage T): 38 chats placed on Freestyle before the disk filled were refused at 95 percent and failed
	// instead of starting on EC2.
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	const provisionSession = vi.fn(async () => {
		throw new Error(STORAGE_FULL_MESSAGE);
	});
	const placeNewMachine = vi
		.fn()
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce({ providerRef: "ytimesy-ag-ec2" });
	const bound = await bindAgentSessionMachine({ provisionSession } as never, {
		userId: "owner",
		projectId: "project",
		harness: "api",
		sessionId: "chat",
		placeNewMachine,
	});
	expect(bound.providerRef).toBe("ytimesy-ag-ec2");
	expect(bound.session.machineProvider).toBe("ec2");
	expect(placeNewMachine).toHaveBeenLastCalledWith(
		expect.objectContaining({ avoidFreestyle: true }),
	);
});

it("deletes the machine copied ahead for a chat that placement then put on EC2", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	mocks.prewarmed.mockResolvedValue("vm-prewarmed");
	const destroy = vi.fn(async () => undefined);
	await bindAgentSessionMachine(
		{ provisionSession: vi.fn(), destroy } as never,
		{
			userId: "owner",
			projectId: "project",
			harness: "api",
			sessionId: "chat",
			placeNewMachine: async () => ({ providerRef: "ytimesy-ag-ec2" }),
		},
	);
	expect(destroy).toHaveBeenCalledWith("vm-prewarmed");
	expect(mocks.finishPrewarm).toHaveBeenCalledWith("chat", { swept: true });
});

it("keeps the copied-ahead machine when the chat stays on Freestyle", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	mocks.prewarmed.mockResolvedValue("vm-prewarmed");
	const destroy = vi.fn(async () => undefined);
	await bindAgentSessionMachine(
		{
			provisionSession: vi.fn(async () => "vm-prewarmed"),
			exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			writeTextFile: async () => {},
			destroy,
		} as never,
		{
			userId: "owner",
			projectId: "project",
			harness: "api",
			sessionId: "chat",
			placeNewMachine: async () => null,
		},
	);
	expect(destroy).not.toHaveBeenCalled();
});

it("never places a chat that already has a machine (no cross-provider moves)", async () => {
	const placeNewMachine = vi.fn(async () => ({ providerRef: "elsewhere" }));
	const bound = await bindAgentSessionMachine(
		{
			restoreRetainedSession: async () => "vm-1",
			ensureRunning: async () => {},
		} as never,
		{
			userId: "owner",
			projectId: "project",
			harness: "api",
			sessionId: "chat",
			placeNewMachine,
		},
	);
	expect(bound.providerRef).toBe("vm-1");
	expect(placeNewMachine).not.toHaveBeenCalled();
});

const capRefusal = () =>
	Object.assign(new Error("The workspace machine could not be created."), {
		detail:
			"FreestyleApiError 429 LIMIT_EXCEEDED /v5/vms: Account resource limit exceeded",
	});

it("falls back to EC2 when Freestyle refuses the create at its running cap", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	const provisionSession = vi.fn(async (..._args: unknown[]) => {
		throw capRefusal();
	});
	const placeNewMachine = vi
		.fn()
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce({ providerRef: "ytimesy-ag-ec2" });
	const bound = await bindAgentSessionMachine(
		{
			provisionSession,
			exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			writeTextFile: async () => {},
		} as never,
		{
			userId: "owner",
			projectId: "project",
			harness: "api",
			sessionId: "chat",
			placeNewMachine,
		},
	);
	expect(bound.providerRef).toBe("ytimesy-ag-ec2");
	expect(bound.session.machineProvider).toBe("ec2");
	expect(provisionSession).toHaveBeenCalledOnce();
	expect(provisionSession.mock.calls[0]?.[3]).toEqual({
		giveUpAtRunningCap: true,
	});
	expect(placeNewMachine).toHaveBeenLastCalledWith(
		expect.objectContaining({ id: "chat", avoidFreestyle: true }),
	);
});

it("on an account-full refusal, runs an eviction pass and retries the create on Freestyle once before overflowing to EC2", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	const provisionSession = vi
		.fn()
		.mockRejectedValueOnce(capRefusal())
		.mockResolvedValueOnce("vm-after-eviction");
	const placeNewMachine = vi.fn(async () => null);
	const evictForRoom = vi.fn(async () => 12);
	const bound = await bindAgentSessionMachine(
		{
			provisionSession,
			exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			writeTextFile: async () => {},
		} as never,
		{
			userId: "owner",
			projectId: "project",
			harness: "api",
			sessionId: "chat",
			placeNewMachine,
			evictForRoom,
		},
	);
	expect(evictForRoom).toHaveBeenCalledOnce();
	expect(provisionSession).toHaveBeenCalledTimes(2);
	expect(bound.providerRef).toBe("vm-after-eviction");
	expect(placeNewMachine).toHaveBeenCalledTimes(1);
});

it("overflows to EC2 as before when the eviction pass freed nothing, or failed", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	for (const evictForRoom of [
		vi.fn(async () => 0),
		vi.fn(async () => {
			throw new Error("db down");
		}),
	]) {
		const provisionSession = vi.fn(async (..._args: unknown[]) => {
			throw capRefusal();
		});
		const placeNewMachine = vi
			.fn()
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ providerRef: "ytimesy-ag-ec2" });
		const bound = await bindAgentSessionMachine(
			{
				provisionSession,
				exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
				writeTextFile: async () => {},
			} as never,
			{
				userId: "owner",
				projectId: "project",
				harness: "api",
				sessionId: "chat",
				placeNewMachine,
				evictForRoom,
			},
		);
		expect(bound.providerRef).toBe("ytimesy-ag-ec2");
		expect(provisionSession).toHaveBeenCalledOnce();
	}
});

it("surfaces the refusal when EC2 cannot take the chat either", async () => {
	mocks.session.mockResolvedValue({ ...chat, providerRef: null });
	const placeNewMachine = vi.fn(async () => null);
	await expect(
		bindAgentSessionMachine(
			{
				provisionSession: async () => {
					throw capRefusal();
				},
				exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
				writeTextFile: async () => {},
			} as never,
			{
				userId: "owner",
				projectId: "project",
				harness: "api",
				sessionId: "chat",
				placeNewMachine,
			},
		),
	).rejects.toThrow(/could not be created/);
	expect(placeNewMachine).toHaveBeenCalledTimes(2);
});
