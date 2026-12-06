import { Effect } from "effect";
import { WorkspaceId } from "#/domain/ids";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { guestMetadataBlockCommand } from "#/domain/guest-network-guard";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import { deferredApiTurnWorkspace } from "./api-turn-workspace";
import { turnWorkspaceReuse } from "./turn-workspace-reuse";
import type { WorkspaceMachines } from "./workspace-machines";

const mocks = vi.hoisted(() => ({
	read: vi.fn(),
	root: vi.fn(),
	child: vi.fn(),
	checkout: vi.fn(),
	provider: vi.fn(),
	baseline: vi.fn(async () => {}),
	load: vi.fn(() => Effect.succeed({}) as Effect.Effect<object, Error>),
	revision: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
	fileAt: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
	template: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
}));
vi.mock("../adapters/prepared-checkout", () => ({
	templateCheckoutCommit: mocks.template,
}));
vi.mock("./verification-baseline", () => ({
	establishVerificationBaselines: mocks.baseline,
}));
vi.mock("../adapters/agent-sessions", () => ({
	agentSessionForOwner: mocks.read,
	agentSessionMetadataForOwner: mocks.read,
}));
vi.mock("./agent-session-machine", () => ({
	bindAgentSessionMachine: mocks.root,
	bindPreparedAgentTaskMachine: mocks.child,
}));
vi.mock("./session-workspace-machines", () => ({
	machinesForAgentSession: (machines: unknown) => machines,
}));
vi.mock("./project-workspace", () => ({
	loadTenantProjectCheckout: () => mocks.load(),
	ensureProjectCheckout: (
		_machines: unknown,
		_vm: unknown,
		checkout: unknown,
		provider?: unknown,
	) => {
		mocks.checkout(checkout);
		mocks.provider(provider);
		return Effect.void;
	},
	checkoutGitHubReads: (checkout: unknown) => ({
		baseRevision: () => mocks.revision(checkout),
		fileAt: mocks.fileAt,
	}),
}));

const root = {
	id: "root",
	userId: "owner",
	projectId: "project",
	harness: "codex",
	taskPlacement: null,
} as AgentSessionRecord;
const machines = {
	ensureRunning: vi.fn(async () => undefined),
	readTextFile: vi.fn(async () => "/workspace/repo"),
	// The cloud metadata block each preparation runs.
	exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
} as unknown as WorkspaceMachines;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.load.mockImplementation(() => Effect.succeed({}));
	mocks.template.mockResolvedValue(null);
	mocks.root.mockImplementation(async () => ({
		session: root,
		providerRef: "vm-root",
	}));
	mocks.child.mockImplementation(async (_machines, input) => ({
		session: input.task,
		providerRef:
			input.task.agentRole && input.task.agentRole !== "writer"
				? "vm-root"
				: "vm-child",
	}));
});

it("does not bind until a repository tool asks, and shares concurrent preparation", async () => {
	const prepare = deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	);
	expect(mocks.root).not.toHaveBeenCalled();
	const [first, second] = await Promise.all([prepare(), prepare()]);
	expect(first).toBe(second);
	expect(mocks.root).toHaveBeenCalledTimes(1);
	// Every prepared VM refuses cloud metadata (as root) before it is used.
	expect(vi.mocked(machines.exec)).toHaveBeenCalledWith(
		expect.anything(),
		guestMetadataBlockCommand(),
		30_000,
	);
});

it("prepares the checkout for the provider the chat's machine is on", async () => {
	mocks.root.mockImplementationOnce(async () => ({
		session: { ...root, machineProvider: "ec2" },
		providerRef: "ytimesy-ag-ec2",
	}));
	await deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	)();
	expect(mocks.provider).toHaveBeenLastCalledWith("ec2");
	// A session read before machine_provider existed is a Freestyle one.
	await deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	)();
	expect(mocks.provider).toHaveBeenLastCalledWith("freestyle");
});

it("marks the workspace when the chat's machine was replaced, and not otherwise", async () => {
	mocks.root.mockImplementationOnce(async () => ({
		session: root,
		providerRef: "vm-new",
		replaced: true,
		replacedProviderRef: "vm-old",
	}));
	const replaced = await deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	)();
	expect(replaced.replacedFrom).toBe("vm-old");
	const ordinary = await deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	)();
	expect(ordinary.replacedFrom).toBeUndefined();
});

it("binds a shared child to its parent's workspace without preparing a checkout", async () => {
	mocks.read.mockResolvedValue(root);
	const task = {
		...root,
		id: "child",
		taskPlacement: "shared",
		parentSessionId: root.id,
		agentRole: "researcher",
	} as AgentSessionRecord;
	const binding = await deferredApiTurnWorkspace(
		machines,
		task,
		new AbortController().signal,
	)();
	expect(binding.vm).toBe("vm-root");
	expect(mocks.root).not.toHaveBeenCalled();
	expect(mocks.child).toHaveBeenCalledWith(
		machines,
		expect.objectContaining({ task }),
	);
	expect(mocks.load).not.toHaveBeenCalled();
	expect(mocks.checkout).not.toHaveBeenCalled();
});

it("fails a shared child clearly when its parent's workspace stays unavailable", async () => {
	vi.useFakeTimers();
	try {
		mocks.read.mockResolvedValue(root);
		mocks.child.mockRejectedValue(
			new Error("Start the parent workspace before sharing its state."),
		);
		const attaching = deferredApiTurnWorkspace(
			machines,
			{
				...root,
				id: "child",
				taskPlacement: "shared",
				parentSessionId: root.id,
				agentRole: "reviewer",
			} as AgentSessionRecord,
			new AbortController().signal,
		)();
		const failed = expect(attaching).rejects.toThrow(
			/parent's workspace is unavailable.*Start the parent workspace/,
		);
		await vi.runAllTimersAsync();
		await failed;
		expect(mocks.checkout).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});

it("rejects cancelled preparation and cross-project shared parents", async () => {
	const controller = new AbortController();
	controller.abort();
	expect(() =>
		deferredApiTurnWorkspace(machines, root, controller.signal)(),
	).toThrow();
	mocks.read.mockResolvedValue({ ...root, projectId: "other" });
	await expect(
		deferredApiTurnWorkspace(
			machines,
			{
				...root,
				id: "child",
				taskPlacement: "shared",
				parentSessionId: root.id,
				agentRole: "reviewer",
			} as AgentSessionRecord,
			new AbortController().signal,
		)(),
	).rejects.toThrow("shared parent");
	expect(mocks.child).not.toHaveBeenCalled();
});

it("reuses a turn's preparation in its next step until the turn forgets it", async () => {
	const reuse = turnWorkspaceReuse(`turn-${Math.random()}:lease`);
	const step = () =>
		deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			reuse,
		)();
	const first = await step();
	const second = await step();
	expect(second).toEqual(first);
	expect(mocks.root).toHaveBeenCalledTimes(1);
	expect(mocks.checkout).toHaveBeenCalledTimes(1);
	expect(mocks.baseline).toHaveBeenCalledTimes(1);
	expect(machines.readTextFile).toHaveBeenCalledTimes(1);
	reuse.forget();
	expect(reuse.read()).toBeUndefined();
	await step();
	expect(mocks.root).toHaveBeenCalledTimes(2);
});

it("does not keep a failed preparation for the next step", async () => {
	const reuse = turnWorkspaceReuse(`turn-${Math.random()}:lease`);
	mocks.root.mockRejectedValueOnce(new Error("bind failed"));
	const step = () =>
		deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			reuse,
		)();
	await expect(step()).rejects.toThrow("bind failed");
	expect(reuse.read()).toBeUndefined();
	await step();
	expect(mocks.root).toHaveBeenCalledTimes(2);
});

it("loads a root chat's checkout plan while its VM is bound, and fails where it used to", async () => {
	const order: string[] = [];
	mocks.load.mockImplementation(() =>
		Effect.sync(() => {
			order.push("checkout");
			return {};
		}),
	);
	let release = () => {};
	mocks.root.mockImplementation(async () => {
		order.push("bind");
		await new Promise<void>((resolve) => {
			release = resolve;
		});
		return { session: root, providerRef: "vm-root" };
	});
	const preparing = deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	)();
	await vi.waitFor(() => expect(order).toEqual(["checkout", "bind"]));
	release();
	await preparing;
	expect(mocks.checkout).toHaveBeenCalledOnce();

	mocks.load.mockImplementation(() =>
		Effect.fail(new Error("Repository access is unavailable.")),
	);
	mocks.root.mockImplementation(async () => {
		throw new Error("bind failed");
	});
	await expect(
		deferredApiTurnWorkspace(machines, root, new AbortController().signal)(),
	).rejects.toThrow("bind failed");
	mocks.root.mockImplementation(async () => ({
		session: root,
		providerRef: "vm-root",
	}));
	await expect(
		deferredApiTurnWorkspace(machines, root, new AbortController().signal)(),
	).rejects.toThrow("Repository access is unavailable.");
});

it("keeps a root chat working when its already-edited checkout cannot pin a baseline", async () => {
	mocks.baseline.mockRejectedValueOnce(
		new Error("A pristine server-owned verification baseline is required"),
	);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const binding = await deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	)();
	expect(binding.vm).toBe("vm-root");
	expect(mocks.baseline).toHaveBeenCalledTimes(1);
	warn.mockRestore();
});

it("still requires the baseline for a writer subagent", async () => {
	mocks.baseline.mockRejectedValueOnce(new Error("not pristine"));
	mocks.read.mockResolvedValue(root);
	await expect(
		deferredApiTurnWorkspace(
			machines,
			{
				...root,
				id: "writer",
				parentSessionId: root.id,
				taskPlacement: "fresh",
				taskAccess: "read_write",
				agentRole: "writer",
			} as AgentSessionRecord,
			new AbortController().signal,
		)(),
	).rejects.toThrow("not pristine");
});

it("hands out the checked-out workspace before its baselines are set, then the whole preparation", async () => {
	let baselined = () => {};
	mocks.baseline.mockImplementationOnce(
		() =>
			new Promise<void>((resolve) => {
				baselined = resolve;
			}),
	);
	const prepare = deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
	);
	const early = await prepare.checkedOut();
	expect(early).toEqual({
		machines,
		vm: "vm-root",
		cwd: "/workspace/repo",
	});
	// The metadata block already ran; the baselines are still being set.
	expect(vi.mocked(machines.exec)).toHaveBeenCalledWith(
		expect.anything(),
		guestMetadataBlockCommand(),
		30_000,
	);
	let whole = false;
	const prepared = prepare().then((value) => {
		whole = true;
		return value;
	});
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(whole).toBe(false);
	baselined();
	expect(await prepared).toEqual(early);
	// A later step's reuse (or a later call) answers at once.
	expect(await prepare.checkedOut()).toEqual(early);
});

it("fails the early checkout with the preparation's failure before the checkout exists", async () => {
	mocks.root.mockRejectedValueOnce(new Error("no capacity"));
	await expect(
		deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
		).checkedOut(),
	).rejects.toThrow("no capacity");
});

describe("a new chat's pinned base", () => {
	const fresh = {
		owner: "acme",
		name: "app",
		fullName: "acme/app",
		branch: "main",
		workingBranch: "ytimesy/fix-login-1234",
		installationId: "1",
		preserveCurrentBranch: true,
		retainExistingBranch: false,
	};
	const sha = "b".repeat(40);
	beforeEach(() => {
		mocks.load.mockImplementation(() => Effect.succeed(fresh));
		mocks.revision.mockResolvedValue(sha);
	});

	it("is read before the VM and the checkout lands on it", async () => {
		let bound = () => {};
		mocks.root.mockImplementation(
			() =>
				new Promise((resolve) => {
					bound = () => resolve({ session: root, providerRef: "vm-root" });
				}),
		);
		const prepare = deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			undefined,
			{ pinNewChatBase: true },
		);
		const preparing = prepare();
		// Known while the VM is still being bound.
		expect(await prepare.pinnedBase()).toBe(sha);
		expect(mocks.revision).toHaveBeenCalledWith(fresh);
		bound();
		await preparing;
		expect(mocks.checkout).toHaveBeenCalledWith({
			...fresh,
			pinnedRevision: sha,
		});
	});

	it.each([
		["not asked for", root, {}, fresh],
		[
			"a chat that already has a machine",
			{ ...root, providerRef: "vm-root" } as AgentSessionRecord,
			{ pinNewChatBase: true },
			fresh,
		],
		[
			"a chat that keeps its legacy checkout",
			root,
			{ pinNewChatBase: true },
			{ ...fresh, retainExistingBranch: true },
		],
	])("is not pinned for %s", async (_case, owner, options, planned) => {
		mocks.load.mockImplementation(() => Effect.succeed(planned));
		const prepare = deferredApiTurnWorkspace(
			machines,
			owner,
			new AbortController().signal,
			undefined,
			options,
		);
		await prepare();
		expect(await prepare.pinnedBase()).toBeNull();
		expect(mocks.revision).not.toHaveBeenCalled();
		expect(mocks.checkout).toHaveBeenCalledWith(planned);
	});

	it("is the template's commit for a chat on the branch its template holds, and the checkout is not moved", async () => {
		const template = "d".repeat(40);
		mocks.template.mockResolvedValue(template);
		mocks.fileAt.mockResolvedValue({ present: false });
		const planned = { ...fresh, workingBranch: "main" };
		mocks.load.mockImplementation(() => Effect.succeed(planned));
		const prepare = deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			undefined,
			{ pinNewChatBase: true },
		);
		await prepare();
		expect(await prepare.pinnedBase()).toBe(template);
		expect(mocks.template).toHaveBeenCalledWith(
			"owner",
			"root",
			"acme/app",
			"main",
		);
		expect(mocks.revision).not.toHaveBeenCalled();
		expect(mocks.checkout).toHaveBeenCalledWith(planned);
		expect(await prepare.pinnedBaseFile(template, "a.json")).toEqual({
			present: false,
		});
	});

	it("is unknown on an existing branch no template build names", async () => {
		const planned = { ...fresh, workingBranch: "feature" };
		mocks.load.mockImplementation(() => Effect.succeed(planned));
		const prepare = deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			undefined,
			{ pinNewChatBase: true },
		);
		await prepare();
		expect(await prepare.pinnedBase()).toBeNull();
		expect(mocks.checkout).toHaveBeenCalledWith(planned);
	});

	it("names the repository path of a fresh template copy before the VM", async () => {
		const prepare = deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			undefined,
			{ pinNewChatBase: true },
		);
		const preparing = prepare();
		expect(await prepare.plannedDirectory()).toBe("/home/ubuntu/app");
		await preparing;
		const existing = deferredApiTurnWorkspace(
			machines,
			{ ...root, providerRef: "vm-root" } as AgentSessionRecord,
			new AbortController().signal,
			undefined,
			{ pinNewChatBase: true },
		);
		await existing();
		expect(await existing.plannedDirectory()).toBeNull();
	});

	it("reads a file from GitHub only at the pinned commit", async () => {
		mocks.fileAt.mockResolvedValue({ present: false });
		const prepare = deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			undefined,
			{ pinNewChatBase: true },
		);
		await prepare();
		expect(await prepare.pinnedBaseFile("c".repeat(40), "a.json")).toBeNull();
		expect(mocks.fileAt).not.toHaveBeenCalled();
		expect(await prepare.pinnedBaseFile(sha, "a.json")).toEqual({
			present: false,
		});
		expect(mocks.fileAt).toHaveBeenCalledWith(sha, "a.json");
		mocks.fileAt.mockRejectedValue(new Error("GitHub unavailable"));
		expect(await prepare.pinnedBaseFile(sha, "a.json")).toBeNull();
	});

	it("reads no file when nothing was pinned", async () => {
		const prepare = deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
		);
		await prepare();
		expect(await prepare.pinnedBaseFile(sha, "a.json")).toBeNull();
		expect(mocks.fileAt).not.toHaveBeenCalled();
	});

	it("is unknown, and the checkout unpinned, when GitHub cannot say", async () => {
		mocks.revision.mockRejectedValue(new Error("GitHub unavailable"));
		const prepare = deferredApiTurnWorkspace(
			machines,
			root,
			new AbortController().signal,
			undefined,
			{ pinNewChatBase: true },
		);
		await prepare();
		expect(await prepare.pinnedBase()).toBeNull();
		expect(mocks.checkout).toHaveBeenCalledWith(fresh);
	});
});

it("tells the caller the VM once it runs, before its checkout", async () => {
	const order: string[] = [];
	mocks.checkout.mockImplementationOnce(() => order.push("checkout"));
	await deferredApiTurnWorkspace(
		machines,
		root,
		new AbortController().signal,
		undefined,
		{ onRunning: (vm) => order.push(`running ${vm}`) },
	)();
	expect(order).toEqual(["running vm-root", "checkout"]);
});

describe("waking notice", () => {
	const later = { ...root, providerRef: "vm-root" } as AgentSessionRecord;
	const notice = () => ({
		begin: vi.fn(async () => {}),
		end: vi.fn(async () => {}),
	});
	const slow = (ms: number, fail = false) =>
		vi
			.mocked(machines.ensureRunning)
			.mockImplementationOnce(
				() =>
					new Promise((resolve, reject) =>
						setTimeout(
							() =>
								fail
									? reject(new Error("no"))
									: resolve(WorkspaceId("vm-root")),
							ms,
						),
					),
			);

	it("says so only when waking a chat's machine takes longer than a moment, and clears it after", async () => {
		vi.useFakeTimers();
		try {
			const waking = notice();
			slow(5_000);
			const prepared = deferredApiTurnWorkspace(
				machines,
				later,
				new AbortController().signal,
				undefined,
				{ wakingNotice: waking },
			)();
			await vi.advanceTimersByTimeAsync(1_000);
			expect(waking.begin).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1_000);
			expect(waking.begin).toHaveBeenCalledTimes(1);
			expect(waking.end).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(4_000);
			await prepared;
			expect(waking.end).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("writes nothing for a machine that is already running, or a chat with no machine yet", async () => {
		const waking = notice();
		await deferredApiTurnWorkspace(
			machines,
			later,
			new AbortController().signal,
			undefined,
			{ wakingNotice: waking },
		)();
		vi.useFakeTimers();
		try {
			slow(5_000);
			const first = deferredApiTurnWorkspace(
				machines,
				root,
				new AbortController().signal,
				undefined,
				{ wakingNotice: waking },
			)();
			await vi.advanceTimersByTimeAsync(6_000);
			await first;
		} finally {
			vi.useRealTimers();
		}
		expect(waking.begin).not.toHaveBeenCalled();
		expect(waking.end).not.toHaveBeenCalled();
	});

	it("clears the notice when the wake fails, and a failing write never fails the turn", async () => {
		vi.useFakeTimers();
		try {
			const waking = notice();
			waking.begin.mockRejectedValueOnce(new Error("db down"));
			waking.end.mockRejectedValueOnce(new Error("db down"));
			slow(5_000, true);
			const prepared = deferredApiTurnWorkspace(
				machines,
				later,
				new AbortController().signal,
				undefined,
				{ wakingNotice: waking },
			)();
			const outcome = expect(prepared).rejects.toThrow("no");
			await vi.advanceTimersByTimeAsync(6_000);
			await outcome;
			expect(waking.end).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});
