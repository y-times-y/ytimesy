import type { ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import type { CheckerMode, LeadMode } from "#/domain/harness-variant";
import { SessionItemId, WorkspaceId } from "#/domain/ids";
import type { FailoverConnection } from "#/domain/model-failover";
import { paidModelQuestion, paidModelYes } from "#/domain/paid-model";
import type { RoleModels } from "#/domain/role-models";
import type { SessionItem } from "#/domain/session-item";
import {
	HARNESS_EXPLORE_HEADING,
	newSidekickState,
	SIDEKICK_EXPLORE_NOTE,
	type SidekickState,
} from "#/domain/sidekick";
import type { SubagentRole } from "#/domain/subagent";
import { withheldPaidModels } from "#/domain/subagent-model-choice";
import { SubagentStartError } from "#/domain/subagent-start";
import type { ThreadModel } from "#/domain/y-squared-models";
import { HELPER_LEAD_STOPPED } from "../adapters/agent-capacity";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import {
	checkerWorkerTools,
	type SubagentToolDeps,
	startHarnessExploration,
	startRuntimeSubagent,
	subagentTools,
} from "./subagent-tools";
import type { WorkspaceMachines } from "./workspace-machines";

const NOW = Date.parse("2026-10-18T12:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

type Row = AgentSessionRecord;

function row(
	id: string,
	parent: string | null,
	fields: Partial<Row> = {},
): Row {
	return {
		id,
		userId: "user",
		projectId: "project",
		parentSessionId: parent,
		title: id,
		turnStatus: "idle",
		harness: "api",
		listedModelId: "anthropic/claude-sonnet-5.5",
		createdAt: at(-10),
		updatedAt: at(-1),
		items: [],
		providerRef: parent ? null : "vm-root",
		...fields,
	} as Row;
}

const userTask: SessionItem[] = [
	{
		kind: "userMessage",
		id: SessionItemId("u1"),
		text: "Add a --json flag to the CLI and test it.",
	},
];

function harness(
	options: {
		sessions?: Row[];
		parent?: Row;
		ancestors?: Row[];
		deps?: Partial<SubagentToolDeps>;
		roleModels?: RoleModels;
		modelChoice?: boolean;
		personCanAnswer?: boolean;
		lead?: LeadMode;
		parentReasoning?: string;
		rigor?: boolean;
		checkerMode?: CheckerMode;
	} = {},
) {
	const sessions: Row[] = options.sessions ?? [
		row("root", null, { items: userTask }),
	];
	const parent = options.parent ?? (sessions[0] as Row);
	let created = 0;
	const exec = vi.fn(async (_vm: WorkspaceId, command: string) => ({
		exitCode: 0,
		stdout: command.includes("status --porcelain")
			? " M src/cli.ts\n?? test/cli.test.ts\n"
			: "",
		stderr: "",
	}));
	const deps = {
		now: () => NOW,
		sleep: vi.fn(async () => {}),
		ancestors: vi.fn(async () => options.ancestors ?? []),
		tree: vi.fn(async () => sessions),
		itemsOfKinds: vi.fn(
			async (_user: string, id: string, kinds: readonly string[]) => {
				const items = sessions.find((entry) => entry.id === id)?.items;
				return (Array.isArray(items) ? items : []).filter((item) =>
					kinds.includes((item as { kind?: string }).kind ?? ""),
				);
			},
		),
		openTask: vi.fn(
			async (input: {
				parentSessionId: string;
				title: string;
				prompt: string;
			}) => {
				const child = row(`child-${++created}`, input.parentSessionId, {
					title: input.title,
					createdAt: at(created),
					turnStatus: "running",
					taskPrompt: input.prompt,
				});
				sessions.push(child);
				return child;
			},
		),
		saveSpec: vi.fn(
			async (
				_user: string,
				id: string,
				spec: { role: SubagentRole; budget: unknown },
			) => {
				const child = sessions.find((entry) => entry.id === id);
				if (child)
					Object.assign(child, {
						agentRole: spec.role,
						agentBudget: spec.budget,
					});
			},
		),
		fork: vi.fn(async () => ({
			vm: WorkspaceId("vm-fork"),
			forkMs: 4200,
			cwd: "/home/user/app",
			base: "base-sha",
			parentHead: "head-sha",
		})),
		saveProviderRef: vi.fn(async () => ({}) as never),
		mergeFork: vi.fn(async () => {}),
		start: vi.fn(async () => ({})),
		routes: vi.fn(async () => []),
		modelChoices: vi.fn(async () => [] as readonly ThreadModel[]),
		markFailed: vi.fn(async () => {}),
		releaseStart: vi.fn(async () => true),
		logStartFailure: vi.fn(),
		takeReport: vi.fn(async () => null),
		message: vi.fn(async () => ({}) as never),
		queueAfterTurn: vi.fn(async () => "queued" as const),
		interrupt: vi.fn(async () => {}),
		stop: vi.fn(async () => {}),
		markRoundStart: vi.fn(async (input: { round: number }) =>
			`start-${input.round}`.padEnd(40, "0"),
		),
		saveSidekick: vi.fn(
			async (id: string, state: SidekickState, options?: object) => {
				const child = sessions.find((entry) => entry.id === id);
				if (child)
					Object.assign(child, {
						agentBudget: {
							...child.agentBudget,
							...(options ? { stopAtStep: undefined } : {}),
							sidekick: state,
						},
					});
			},
		),
		retireSidekick: vi.fn(async () => "retired" as const),
		usageWindowsOpen: vi.fn(async () => {}),
		...options.deps,
	} satisfies SubagentToolDeps;
	const onSidekickRound = vi.fn();
	const context = {
		machines: { exec } as unknown as WorkspaceMachines,
		parent,
		workspace: async () => ({
			machines: { exec } as unknown as WorkspaceMachines,
			vm: WorkspaceId("vm-root"),
			cwd: "/home/user/app",
		}),
		signal: new AbortController().signal,
		deps,
		roleModels: options.roleModels,
		modelChoice: options.modelChoice,
		personCanAnswer: options.personCanAnswer,
		lead: options.lead,
		parentReasoning: options.parentReasoning,
		rigor: options.rigor,
		checkerMode: options.checkerMode,
		onSidekickRound,
	};
	const tools: ToolSet = subagentTools(context);
	const call = (name: string, input: unknown) =>
		tools[name]?.execute?.(
			input as never,
			{
				toolCallId: "call",
				messages: [],
				context: undefined,
			} as never,
		) as Promise<Record<string, unknown>>;
	return { sessions, deps, call, exec, parent, context, onSidekickRound };
}

describe("agent tool", () => {
	it("forks a writer: fresh read-write child, fork VM recorded, level-1 budget, started in the background", async () => {
		const { deps, call } = harness();
		const result = await call("agent", {
			role: "writer",
			title: "Add the flag",
			brief: "Add --json to src/cli.ts only. Report what changed.",
		});
		expect(result).toEqual({
			id: "1",
			name: 'build-1 ("Add the flag")',
			taskId: "child-1",
			role: "writer",
			vm: "fork",
			model: "anthropic/claude-sonnet-5.5",
			budget: { steps: 150, minutes: 30, tokens: 2_000_000 },
			// Starting is not finishing: the lead is told the work is not done.
			status: expect.stringContaining("not finished"),
		});
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({
				placement: "fresh",
				access: "read_write",
				parentSessionId: "root",
				modelId: "anthropic/claude-sonnet-5.5",
			}),
		);
		expect(deps.fork).toHaveBeenCalledWith(
			expect.objectContaining({ parentVm: "vm-root" }),
		);
		expect(deps.saveProviderRef).toHaveBeenCalledWith("child-1", "vm-fork");
		expect(deps.mergeFork).toHaveBeenCalledWith(
			"child-1",
			expect.objectContaining({
				vmId: "vm-fork",
				sourceVmId: "vm-root",
				base: "base-sha",
				parentHead: "head-sha",
			}),
		);
		expect(deps.start).toHaveBeenCalledTimes(1);
	});

	it("shares the VM read-only with a reader and never forks", async () => {
		const { deps, call } = harness();
		const result = await call("agent", {
			role: "researcher",
			title: "Find the CLI entry",
			brief: "Where is the CLI parsed? Cite file:line.",
		});
		expect(result).toMatchObject({
			vm: "shared-read-only",
			role: "researcher",
		});
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ placement: "shared", access: "read_only" }),
		);
		expect(deps.fork).not.toHaveBeenCalled();
	});

	it("builds the checker's brief from the user's task and the deliverable only", async () => {
		const { deps, call } = harness();
		await expect(
			call("agent", {
				role: "checker",
				title: "Check",
				brief: "It works, trust me",
			}),
		).rejects.toThrow("A checker takes no brief");
		await call("agent", { role: "checker", title: "Check" });
		const prompt = vi.mocked(deps.openTask).mock.calls[0]?.[0].prompt as string;
		expect(prompt).toContain("Add a --json flag to the CLI and test it.");
		expect(prompt).toContain("src/cli.ts, test/cli.test.ts");
		expect(prompt).not.toContain("trust me");
	});

	it("refuses before creating anything: depth, live children, tree size, roles", async () => {
		const deep = harness({
			parent: row("l3", "l2", { agentRole: "researcher" }),
			ancestors: [row("l2", "l1"), row("l1", "root"), row("root", null)],
		});
		await expect(
			deep.call("agent", { role: "researcher", title: "x", brief: "y" }),
		).rejects.toThrow("Agents at level 3 cannot spawn. Do this work yourself.");

		const live = (count: number, parent = "root") =>
			Array.from({ length: count }, (_, index) =>
				row(`live-${parent}-${index}`, parent, {
					agentRole: "researcher",
					turnStatus: "running",
					createdAt: at(index),
				}),
			);
		const busy = harness({ sessions: [row("root", null), ...live(4)] });
		await expect(
			busy.call("agent", { role: "researcher", title: "x", brief: "y" }),
		).rejects.toThrow("You already have 4 running agents (at most 4).");

		const level1 = row("p", "root", {
			agentRole: "writer",
			agentBudget: { steps: 150, minutes: 30, tokens: 2_000_000 },
			createdAt: at(-5),
			turnStatus: "running",
		});
		const full = harness({
			sessions: [
				row("root", null),
				level1,
				...live(3),
				...live(4, "other"),
				row("other", "root", { agentRole: "writer", turnStatus: "running" }),
			],
			parent: level1,
			ancestors: [row("root", null)],
		});
		await expect(
			full.call("agent", { role: "researcher", title: "x", brief: "y" }),
		).rejects.toThrow("already runs 8 agents");

		const reader = row("r", "root", { agentRole: "reviewer" });
		const readerParent = harness({
			sessions: [row("root", null), reader],
			parent: reader,
			ancestors: [row("root", null)],
		});
		await expect(
			readerParent.call("agent", { role: "writer", title: "x", brief: "y" }),
		).rejects.toThrow("A read-only agent cannot start a writer");
		const { call, deps } = harness();
		await expect(
			call("agent", { role: "writer", title: "x", brief: "y", wait: true }),
		).rejects.toThrow("Only readers can be awaited");
		await expect(
			call("agent", { role: "reviewer", title: "x" }),
		).rejects.toThrow("A brief is required");
		expect(deps.openTask).not.toHaveBeenCalled();
	});

	it("caps a child's budget at half of its parent's remaining budget", async () => {
		const parent = row("p", "root", {
			agentRole: "writer",
			agentBudget: { steps: 150, minutes: 30, tokens: 2_000_000 },
			agentSteps: 100,
			createdAt: at(-20),
			turnStatus: "running",
		});
		const { deps, call } = harness({
			sessions: [row("root", null), parent],
			parent,
			ancestors: [row("root", null)],
		});
		const result = await call("agent", {
			role: "researcher",
			title: "x",
			brief: "y",
		});
		// Level 2 allows 75 steps / 15 min / 1M; the parent has 50 / 10 / 2M left.
		expect(result.budget).toEqual({ steps: 25, minutes: 5, tokens: 1_000_000 });
		expect(deps.saveSpec).toHaveBeenCalledWith("user", "child-1", {
			role: "researcher",
			budget: {
				steps: 25,
				minutes: 5,
				tokens: 1_000_000,
				priceBasis: "anthropic/claude-sonnet-5.5",
			},
		});
	});

	it("marks the child failed when the fork fails for good, with a plain message", async () => {
		const { deps, call } = harness({
			deps: {
				fork: vi.fn(async () => {
					throw new Error("bad input for the fork");
				}),
			},
		});
		await expect(
			call("agent", { role: "writer", title: "x", brief: "y" }),
		).rejects.toThrow("bad input for the fork");
		expect(deps.markFailed).toHaveBeenCalledWith("child-1");
		expect(deps.start).not.toHaveBeenCalled();
		expect(deps.fork).toHaveBeenCalledTimes(1);
	});

	describe("start retries", () => {
		const args = { role: "writer", title: "x", brief: "y" };
		const transient = () => new Error("ECONNRESET while copying the VM");

		it("retries a transient first start: one row, one fork, one start, no failure, no markFailed", async () => {
			const start = vi
				.fn()
				.mockRejectedValueOnce(
					Object.assign(
						new Error("An unknown error occurred in Effect.tryPromise"),
						{
							error: transient(),
						},
					),
				)
				.mockResolvedValue({});
			const { deps, call, sessions } = harness({ deps: { start } });
			const result = await call("agent", args);
			expect(result.taskId).toBe("child-1");
			expect(start).toHaveBeenCalledTimes(2);
			expect(deps.openTask).toHaveBeenCalledTimes(1);
			expect(deps.fork).toHaveBeenCalledTimes(1);
			expect(deps.saveSpec).toHaveBeenCalledTimes(1);
			expect(deps.markFailed).not.toHaveBeenCalled();
			expect(deps.releaseStart).toHaveBeenCalledTimes(1);
			expect(sessions.filter((entry) => entry.parentSessionId)).toHaveLength(1);
			expect(deps.sleep).toHaveBeenCalledWith(400, expect.anything());
			expect(JSON.stringify(result)).not.toMatch(/Effect|couldn't/i);
		});

		it("reuses a fork that an earlier attempt finished", async () => {
			const start = vi
				.fn()
				.mockRejectedValueOnce(transient())
				.mockRejectedValueOnce(transient())
				.mockResolvedValue({});
			const { deps, call } = harness({ deps: { start } });
			await call("agent", args);
			expect(deps.fork).toHaveBeenCalledTimes(1);
			expect(deps.mergeFork).toHaveBeenCalledTimes(1);
			expect(deps.sleep).toHaveBeenNthCalledWith(2, 1200, expect.anything());
		});

		it("retries a refused fork copy", async () => {
			const fork = vi
				.fn()
				.mockRejectedValueOnce(new Error("VM copy refused: resource busy"))
				.mockResolvedValue({
					vm: WorkspaceId("vm-fork"),
					forkMs: 1,
					cwd: "/x",
					base: "b",
					parentHead: "h",
				});
			const { deps, call } = harness({ deps: { fork } });
			await call("agent", args);
			expect(fork).toHaveBeenCalledTimes(2);
			expect(deps.openTask).toHaveBeenCalledTimes(1);
			expect(deps.start).toHaveBeenCalledTimes(1);
		});

		it("fails cleanly after every attempt: plain message, logged per attempt, row marked failed", async () => {
			const start = vi.fn(async () => {
				throw Object.assign(
					new Error("An unknown error occurred in Effect.tryPromise"),
					{ error: new Error("ETIMEDOUT talking to the provider") },
				);
			});
			const { deps, call, sessions } = harness({ deps: { start } });
			const error = await call("agent", args).then(
				() => null,
				(e: Error & { retryable?: boolean; stage?: string }) => e,
			);
			expect(error?.message).toBe(
				"Couldn't start the helper (the machine took too long to respond). I retried 3 times. Try again in a moment; nothing was changed.",
			);
			expect(error?.message).not.toMatch(/Effect|tryPromise/);
			expect(error?.retryable).toBe(true);
			expect(start).toHaveBeenCalledTimes(3);
			expect(deps.logStartFailure).toHaveBeenCalledTimes(3);
			expect(deps.logStartFailure).toHaveBeenLastCalledWith({
				stage: "reserve",
				retryable: true,
				cause: "ETIMEDOUT talking to the provider",
				attempt: 3,
			});
			expect(deps.markFailed).toHaveBeenCalledTimes(1);
			expect(deps.openTask).toHaveBeenCalledTimes(1);
			expect(sessions.filter((entry) => entry.parentSessionId)).toHaveLength(1);
			// Every reservation was released, but the last (marked failed instead).
			expect(deps.releaseStart).toHaveBeenCalledTimes(3);
		});

		it("does not retry a permanent error", async () => {
			const start = vi.fn(async () => {
				throw new Error(
					"The subagent is already running or no longer available.",
				);
			});
			const { deps, call } = harness({ deps: { start } });
			await expect(call("agent", args)).rejects.toThrow("already running");
			expect(start).toHaveBeenCalledTimes(1);
			expect(deps.sleep).not.toHaveBeenCalled();
			expect(deps.logStartFailure).toHaveBeenCalledWith(
				expect.objectContaining({ retryable: false, attempt: 1 }),
			);
		});

		it("a start refused because the person pressed Stop is not a failure", async () => {
			const start = vi.fn(async () => {
				throw new Error(HELPER_LEAD_STOPPED);
			});
			const { deps, call } = harness({ deps: { start } });
			await expect(call("agent", args)).rejects.toThrow("was stopped");
			expect(start).toHaveBeenCalledTimes(1);
			expect(deps.markFailed).not.toHaveBeenCalled();
		});

		it("treats a first turn that already queued as started", async () => {
			const start = vi.fn(async () => {
				throw new SubagentStartError(
					"enqueue-first-turn",
					new Error("ECONNRESET after queueing"),
					true,
				);
			});
			const releaseStart = vi.fn(async () => false);
			const { deps, call } = harness({ deps: { start, releaseStart } });
			const result = await call("agent", args);
			expect(result.taskId).toBe("child-1");
			expect(start).toHaveBeenCalledTimes(1);
			expect(deps.markFailed).not.toHaveBeenCalled();
		});
	});

	it("checks the usage windows before opening a child or forking its VM", async () => {
		const { deps, call } = harness({
			deps: {
				usageWindowsOpen: vi.fn(async () => {
					throw new Error(
						"You have reached your 5-hour cloud usage limit, so new work cannot start.",
					);
				}),
			},
		});
		await expect(
			call("agent", { role: "writer", title: "x", brief: "y" }),
		).rejects.toThrow("5-hour cloud usage limit");
		expect(deps.usageWindowsOpen).toHaveBeenCalledWith("user");
		expect(deps.openTask).not.toHaveBeenCalled();
		expect(deps.fork).not.toHaveBeenCalled();
		expect(deps.start).not.toHaveBeenCalled();
	});

	it("returns an awaited reader's report and claims it so it is not delivered twice", async () => {
		const takeReport = vi
			.fn()
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({
				outcome: "completed",
				report: "Found it at src/cli.ts:12",
			});
		const { call, deps } = harness({ deps: { takeReport } });
		const result = await call("agent", {
			role: "researcher",
			title: "x",
			brief: "y",
			wait: true,
		});
		expect(result).toMatchObject({
			outcome: "completed",
			report: "Found it at src/cli.ts:12",
		});
		expect(deps.sleep).toHaveBeenCalledTimes(1);
	});
});

describe("agent_send", () => {
	const tree = () => [
		row("root", null),
		row("w", "root", { agentRole: "writer", turnStatus: "running" }),
	];

	it("steers a running child and stops one on request", async () => {
		const { call, deps } = harness({ sessions: tree() });
		expect(
			await call("agent_send", { id: "1", message: "Use port 4001." }),
		).toEqual({
			id: "1",
			name: 'build-1 ("w")',
			status: "message queued",
			delivery: "next step",
		});
		expect(deps.message).toHaveBeenCalledWith(
			expect.objectContaining({ id: "root" }),
			"w",
			"Use port 4001.",
			expect.any(String),
		);
		expect(deps.stop).not.toHaveBeenCalled();
		const stopped = await call("agent_send", { id: "1", stop: true });
		expect(stopped.status).toBe("stopping");
		expect(deps.stop).toHaveBeenCalledWith("w");
		expect(vi.mocked(deps.message).mock.calls[1]?.[2]).toContain(
			"write your report now",
		);
	});

	it.each(["steer", "queue", "interrupt"])(
		"%s starts the next turn of a helper that waits to be woken: it has no step to reach",
		async (mode) => {
			const { call, deps } = harness({
				sessions: [
					row("root", null),
					row("r", "root", {
						agentRole: "researcher",
						turnStatus: "completed",
						taskState: "waiting",
					}),
				],
			});
			const result = await call("agent_send", {
				id: "1",
				message: "Look at the deploy too.",
				mode,
			});
			expect(result.delivery).not.toBe("next step");
			expect(deps.message).toHaveBeenCalledOnce();
			expect(deps.queueAfterTurn).not.toHaveBeenCalled();
			expect(deps.interrupt).not.toHaveBeenCalled();
		},
	);

	it("mode defaults to steer: delivered at the next step, no queue, no interrupt", async () => {
		const { call, deps } = harness({ sessions: tree() });
		const result = await call("agent_send", { id: "1", message: "Use 4001." });
		expect(result.delivery).toBe("next step");
		expect(deps.message).toHaveBeenCalledTimes(1);
		expect(deps.queueAfterTurn).not.toHaveBeenCalled();
		expect(deps.interrupt).not.toHaveBeenCalled();
		const explicit = await call("agent_send", {
			id: "1",
			message: "Use 4002.",
			mode: "steer",
		});
		expect(explicit.delivery).toBe("next step");
		expect(deps.message).toHaveBeenCalledTimes(2);
	});

	it("queue on a running agent waits for its turn to end (after turn), several in order, without steering", async () => {
		const { call, deps } = harness({ sessions: tree() });
		for (const message of ["first", "second"]) {
			const result = await call("agent_send", {
				id: "1",
				message,
				mode: "queue",
			});
			expect(result).toMatchObject({
				id: "1",
				status: "message queued",
				delivery: "after turn",
			});
		}
		expect(
			vi.mocked(deps.queueAfterTurn).mock.calls.map((args) => args[2]),
		).toEqual(["first", "second"]);
		// each send has its own request id, so both rows are kept
		const ids = vi
			.mocked(deps.queueAfterTurn)
			.mock.calls.map((args) => args[3]);
		expect(new Set(ids).size).toBe(2);
		expect(deps.message).not.toHaveBeenCalled();
		expect(deps.interrupt).not.toHaveBeenCalled();
	});

	it("queue says so when the cap is reached, and sends as to an idle agent when its turn ended meanwhile", async () => {
		const full = harness({
			sessions: tree(),
			deps: { queueAfterTurn: vi.fn(async () => "full" as const) },
		});
		await expect(
			full.call("agent_send", { id: "1", message: "x", mode: "queue" }),
		).rejects.toThrow("already has 50 messages waiting");
		const raced = harness({
			sessions: tree(),
			deps: { queueAfterTurn: vi.fn(async () => "not-running" as const) },
		});
		await raced.call("agent_send", { id: "1", message: "x", mode: "queue" });
		expect(raced.deps.message).toHaveBeenCalledTimes(1);
	});

	it("interrupt stops the running turn and puts the message first, keeping the queue", async () => {
		const { call, deps } = harness({ sessions: tree() });
		const result = await call("agent_send", {
			id: "1",
			message: "Stop that, do this.",
			mode: "interrupt",
		});
		expect(result).toMatchObject({ id: "1", delivery: "interrupt" });
		expect(deps.interrupt).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ id: "root" }),
			"w",
			"Stop that, do this.",
			expect.any(String),
		);
		// not the wrap-up stop, not steering, not a plain queue
		expect(deps.stop).not.toHaveBeenCalled();
		expect(deps.message).not.toHaveBeenCalled();
		expect(deps.queueAfterTurn).not.toHaveBeenCalled();
	});

	it("an idle agent starts its next round with the message in every mode, and the result says so", async () => {
		for (const mode of ["steer", "queue", "interrupt"]) {
			const { call, deps } = harness({
				sessions: [
					row("root", null),
					row("w", "root", { agentRole: "writer", turnStatus: "idle" }),
				],
			});
			const result = await call("agent_send", {
				id: "1",
				message: "Next: add tests.",
				mode,
			});
			expect(result.delivery).toBe("now");
			expect(result.note).toContain("idle");
			expect(result.note).toContain("next round");
			expect(deps.message).toHaveBeenCalledWith(
				expect.anything(),
				"w",
				"Next: add tests.",
				expect.any(String),
			);
			expect(deps.queueAfterTurn).not.toHaveBeenCalled();
			expect(deps.interrupt).not.toHaveBeenCalled();
		}
	});

	it("stop with a message keeps the wrap-up path whatever the mode", async () => {
		const { call, deps } = harness({ sessions: tree() });
		const result = await call("agent_send", {
			id: "1",
			message: "bye",
			stop: true,
			mode: "queue",
		});
		expect(result.status).toBe("stopping");
		expect(deps.stop).toHaveBeenCalledWith("w");
		expect(deps.queueAfterTurn).not.toHaveBeenCalled();
	});

	it("the description and schema carry the mode guidance line; the schema rejects an unknown mode", () => {
		const { context } = harness({ sessions: tree() });
		const tool = subagentTools(context).agent_send as unknown as {
			inputSchema: { safeParse: (input: unknown) => { success: boolean } };
			description: string;
		};
		expect(tool.description).toContain(
			"Steer for a correction while it works (no extra turn), queue when the next instruction can wait for its report, interrupt only to stop wrong work.",
		);
		const parse = (input: unknown) => tool.inputSchema.safeParse(input).success;
		expect(parse({ id: "1", message: "x", mode: "queue" })).toBe(true);
		expect(parse({ id: "1", message: "x", mode: "now" })).toBe(false);
		expect(parse({ id: "1", message: "x" })).toBe(true);
	});

	it("names the caller's own agents when the id is not one of them", async () => {
		const { call } = harness({ sessions: tree() });
		await expect(
			call("agent_send", { id: "2", message: "hi" }),
		).rejects.toThrow("No agent 2 of yours. Your agents: 1 (writer, working).");
		await expect(call("agent_send", { id: "1" })).rejects.toThrow(
			"Pass a message, stop: true, or both.",
		);
	});
});

describe("runtime-started subagents (the attempt loop)", () => {
	it("starts a read-only checker with the runtime's brief and a capped budget", async () => {
		const { deps, exec, parent } = harness();
		const machines = { exec } as unknown as WorkspaceMachines;
		const started = await startRuntimeSubagent(
			{
				machines,
				parent,
				workspace: async () => ({
					machines,
					vm: WorkspaceId("vm-root"),
					cwd: "/home/user/app",
				}),
				signal: new AbortController().signal,
				deps,
			},
			{
				role: "checker",
				title: "Check attempt 1 of 3",
				brief: "<task>Add a --json flag</task> runtime brief",
				cap: { steps: 60, minutes: 4, tokens: 800_000 },
			},
		);
		expect(started).toEqual({
			sessionId: "child-1",
			budget: {
				steps: 60,
				minutes: 4,
				tokens: 800_000,
				priceBasis: "anthropic/claude-sonnet-5.5",
			},
			model: { harness: "api", modelId: "anthropic/claude-sonnet-5.5" },
		});
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: "<task>Add a --json flag</task> runtime brief",
				placement: "shared",
				access: "read_only",
			}),
		);
		expect(deps.saveSpec).toHaveBeenCalledWith("user", "child-1", {
			role: "checker",
			budget: {
				steps: 60,
				minutes: 4,
				tokens: 800_000,
				priceBasis: "anthropic/claude-sonnet-5.5",
			},
		});
		expect(deps.fork).not.toHaveBeenCalled();
		expect(deps.start).toHaveBeenCalledOnce();
	});

	it("never raises a budget above the admitted one", async () => {
		const { deps, exec, parent } = harness();
		const machines = { exec } as unknown as WorkspaceMachines;
		const started = await startRuntimeSubagent(
			{
				machines,
				parent,
				workspace: async () => ({
					machines,
					vm: WorkspaceId("vm-root"),
					cwd: "/w",
				}),
				signal: new AbortController().signal,
				deps,
			},
			{ role: "reviewer", title: "Judge", brief: "b", cap: { steps: 999 } },
		);
		expect(started.budget).toEqual({
			steps: 150,
			minutes: 30,
			tokens: 2_000_000,
			priceBasis: "anthropic/claude-sonnet-5.5",
		});
	});
});

describe("role models", () => {
	const CONNECTION = "11111111-1111-4111-8111-111111111111";
	const routes: FailoverConnection[] = [
		{
			key: "codex",
			label: "Codex",
			kind: "subscription",
			revision: "",
			models: [
				{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", reasoning: ["low", "high"] },
				{ id: "gpt-6-luna", label: "GPT-6 Luna", reasoning: ["low", "high"] },
			],
		},
		{
			key: CONNECTION,
			label: "OpenRouter",
			kind: "gateway",
			provider: "openrouter",
			baseUrl: "https://openrouter.ai/api/v1",
			revision: "r1",
			models: [{ id: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash" }],
		},
	];

	it("runs a role on its own route and effort, with tokens counted at the builder's price", async () => {
		const { deps, call } = harness({
			roleModels: { researcher: { model: "codex:gpt-6-luna", effort: "low" } },
			deps: { routes: vi.fn(async () => routes) },
		});
		const result = await call("agent", {
			role: "researcher",
			title: "Find it",
			brief: "Where is the CLI parsed?",
		});
		// An API (Sonnet) builder starts a Codex-plan child.
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ harness: "codex", modelId: "gpt-6-luna" }),
		);
		expect(deps.start).toHaveBeenCalledWith(expect.anything(), "child-1", {
			reasoning: "low",
		});
		expect(result.model).toBe("GPT-6 Luna · Codex");
		// Luna is far cheaper than Sonnet: the 2M builder-token budget is shown
		// in Luna's tokens at the 4× hard cap.
		expect(result.budget).toEqual({
			steps: 150,
			minutes: 30,
			tokens: 8_000_000,
		});
		expect(result).not.toHaveProperty("modelNotice");
	});

	it("gives a child the parent's effort unless its entry sets one", async () => {
		const inherits = harness({
			roleModels: { checker: { model: "codex:gpt-6-luna" } },
			deps: { routes: vi.fn(async () => routes) },
			parentReasoning: "high",
		});
		await inherits.call("agent", { role: "checker", title: "Check it" });
		expect(inherits.deps.start).toHaveBeenCalledWith(
			expect.anything(),
			"child-1",
			{ reasoning: "high" },
		);
		const own = harness({
			roleModels: { checker: { model: "codex:gpt-6-luna", effort: "low" } },
			deps: { routes: vi.fn(async () => routes) },
			parentReasoning: "high",
		});
		await own.call("agent", { role: "checker", title: "Check it" });
		expect(own.deps.start).toHaveBeenCalledWith(expect.anything(), "child-1", {
			reasoning: "low",
		});
		// An effort the child's route does not offer: its default.
		const unoffered = harness({
			roleModels: { checker: { model: "codex:gpt-6-luna" } },
			deps: { routes: vi.fn(async () => routes) },
			parentReasoning: "xhigh",
		});
		await unoffered.call("agent", { role: "checker", title: "Check it" });
		expect(unoffered.deps.start).toHaveBeenCalledWith(
			expect.anything(),
			"child-1",
			undefined,
		);
	});

	it("resolves an API model under any connection for a role", async () => {
		const { deps, call } = harness({
			roleModels: { writer: { model: "api:gemini-3.8-flash" } },
			deps: { routes: vi.fn(async () => routes) },
		});
		await call("agent", { role: "writer", title: "w", brief: "b" });
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({
				harness: "api",
				modelId: `api/${CONNECTION}/google%2Fgemini-3.8-flash`,
			}),
		);
	});

	it("falls back to the parent's model with a notice when the route is unavailable", async () => {
		const { deps, call } = harness({
			roleModels: { reviewer: { model: "codex:gpt-6-astra" } },
			deps: { routes: vi.fn(async () => routes) },
		});
		const result = await call("agent", {
			role: "reviewer",
			title: "r",
			brief: "b",
		});
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({
				harness: "api",
				modelId: "anthropic/claude-sonnet-5.5",
			}),
		);
		expect(String(result.modelNotice)).toContain(
			'roleModels.reviewer "codex:gpt-6-astra" is not available',
		);
	});

	it("gives the runtime's judge the judge entry, else the reviewer's", async () => {
		const { deps, exec, parent } = harness({
			deps: { routes: vi.fn(async () => routes) },
		});
		const machines = { exec } as unknown as WorkspaceMachines;
		const started = await startRuntimeSubagent(
			{
				machines,
				parent,
				workspace: async () => ({
					machines,
					vm: WorkspaceId("vm-root"),
					cwd: "/w",
				}),
				signal: new AbortController().signal,
				deps,
				roleModels: { reviewer: { model: "gpt-6-luna" } },
			},
			{ role: "reviewer", modelRole: "judge", title: "Judge", brief: "b" },
		);
		expect(started.model).toEqual({ harness: "codex", modelId: "gpt-6-luna" });
		expect(deps.routes).toHaveBeenCalledWith("user");
	});

	it("never lists routes when no role model is set", async () => {
		const routesFake = vi.fn(async () => routes);
		const { call } = harness({ deps: { routes: routesFake } });
		await call("agent", { role: "researcher", title: "x", brief: "y" });
		expect(routesFake).not.toHaveBeenCalled();
	});
});

describe("lead mode fusion: the persistent sidekick", () => {
	const brief = {
		role: "writer",
		title: "Add the flag",
		brief: "Add --json to src/cli.ts; done when npm test passes.",
	};
	/** A sidekick in the lead's checkout that reported round `round` and is idle now. */
	const idleSidekick = (fields: Partial<SidekickState> = {}) =>
		row("s", "root", {
			agentRole: "writer",
			turnStatus: "completed",
			agentSteps: 40,
			taskPlacement: "shared",
			taskAccess: "read_write",
			providerRef: "vm-root",
			agentBudget: {
				steps: 150,
				minutes: 30,
				tokens: 2_000_000,
				sidekick: {
					...newSidekickState({ tokens: 2_000_000 }, at(-10)),
					...fields,
				},
			},
		});

	it("makes the lead's first writer its sidekick in the lead's own checkout (no fork) and refuses a second writer while it lives", async () => {
		const { call, deps, sessions, onSidekickRound } = harness({
			lead: "fusion",
		});
		const started = await call("agent", brief);
		expect(started).toMatchObject({
			id: "1",
			role: "writer",
			vm: "shared-writer",
		});
		expect(started.sidekick).toContain(
			"Your persistent writer for this chat: up to 6 rounds per user request",
		);
		expect(started.sidekick).toContain(
			"It works in your checkout; while it works your edits and commands are refused",
		);
		// A writer on the lead's machine, not a fork.
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({
				placement: "shared",
				access: "read_write",
				sharedWriter: true,
			}),
		);
		expect(deps.fork).not.toHaveBeenCalled();
		expect(deps.mergeFork).not.toHaveBeenCalled();
		// Round 1 starts from a snapshot of the lead's checkout; the lead stops writing.
		expect(deps.markRoundStart).toHaveBeenCalledWith(
			expect.objectContaining({ vm: "vm-root", label: "1", round: 1 }),
		);
		expect(onSidekickRound).toHaveBeenCalled();
		const child = sessions.find((entry) => entry.id === "child-1");
		expect(child?.agentBudget?.sidekick).toMatchObject({
			round: 1,
			maxRounds: 6,
			roundStartSteps: 0,
			roundTokens: 1_000_000,
		});
		expect(child?.agentBudget?.sidekick?.rounds[0]?.base).toMatch(/^start-1/);
		await expect(call("agent", { ...brief, title: "Another" })).rejects.toThrow(
			"Your writer 1 is still available (working): send it the next brief or feedback with agent_send (id 1)",
		);
		// Readers are still fine beside it.
		await call("agent", {
			role: "researcher",
			title: "Map",
			brief: "Where is X?",
		});
		expect(deps.openTask).toHaveBeenCalledTimes(2);
	});

	it("keeps ordinary forked writers with lead=off", async () => {
		const { call, sessions, deps } = harness();
		const started = await call("agent", brief);
		expect(started.sidekick).toBeUndefined();
		expect(started.vm).toBe("fork");
		expect(deps.fork).toHaveBeenCalled();
		expect(deps.markRoundStart).not.toHaveBeenCalled();
		expect(
			sessions.find((entry) => entry.id === "child-1")?.agentBudget?.sidekick,
		).toBeUndefined();
		await call("agent", { ...brief, title: "Second writer" });
	});

	it("starts round 2 in the same session from a snapshot of the lead's checkout, then delivers the feedback", async () => {
		const sessions = [row("root", null), idleSidekick()];
		const { call, deps, onSidekickRound } = harness({
			sessions,
			lead: "fusion",
		});
		const result = await call("agent_send", {
			id: "1",
			message: "The --json output misses the exit code; add it and test it.",
		});
		expect(result).toMatchObject({
			id: "1",
			status: "round 2/6 started",
			delivery: "now",
		});
		expect(result.checkout).toContain("it works in your checkout now");
		expect(deps.markRoundStart).toHaveBeenCalledWith(
			expect.objectContaining({ vm: "vm-root", label: "1", round: 2 }),
		);
		expect(onSidekickRound).toHaveBeenCalled();
		const state = sessions[1]?.agentBudget?.sidekick as SidekickState;
		expect(state).toMatchObject({ round: 2, roundStartSteps: 40 });
		expect(state.rounds.at(-1)?.n).toBe(2);
		expect(state.rounds.at(-1)?.base).toMatch(/^start-2/);
		expect(deps.saveSidekick).toHaveBeenCalledWith("s", expect.anything(), {
			clearStop: true,
		});
		// The same agent session (its context) receives the message; nothing new is spawned.
		expect(deps.openTask).not.toHaveBeenCalled();
		expect(deps.fork).not.toHaveBeenCalled();
		expect(deps.mergeFork).not.toHaveBeenCalled();
		const [, recipient, text] = vi.mocked(deps.message).mock.calls[0] ?? [];
		expect(recipient).toBe("s");
		expect(text).toMatch(
			/^Round 2\/6 from Main\. You work in Main's checkout as it is now/,
		);
		expect(text).toContain("The --json output misses the exit code");
		// The snapshot comes before delivery.
		expect(
			vi.mocked(deps.markRoundStart).mock.invocationCallOrder[0],
		).toBeLessThan(
			vi.mocked(deps.message).mock.invocationCallOrder[0] as number,
		);
	});

	it("still starts a round when the checkout cannot be snapshotted", async () => {
		const sessions = [row("root", null), idleSidekick()];
		const { call, deps } = harness({
			sessions,
			lead: "fusion",
			deps: {
				markRoundStart: vi.fn(async () => {
					throw new Error("git is gone");
				}),
			},
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			(await call("agent_send", { id: "1", message: "next" })).status,
		).toBe("round 2/6 started");
		warn.mockRestore();
		const state = sessions[1]?.agentBudget?.sidekick as SidekickState;
		expect(state.rounds.at(-1)?.base).toBeUndefined();
		expect(deps.message).toHaveBeenCalled();
	});

	it("steers a working sidekick without a new round", async () => {
		const sessions = [
			row("root", null),
			{ ...idleSidekick(), turnStatus: "running" } as never,
		];
		const { call, deps } = harness({ sessions, lead: "fusion" });
		expect(
			await call("agent_send", { id: "1", message: "Use port 4001." }),
		).toMatchObject({
			status: "message queued",
		});
		expect(deps.markRoundStart).not.toHaveBeenCalled();
		expect(deps.saveSidekick).not.toHaveBeenCalled();
	});

	it("caps the rounds and refuses a retired sidekick", async () => {
		const full = harness({
			sessions: [row("root", null), idleSidekick({ round: 6 })],
			lead: "fusion",
		});
		await expect(
			full.call("agent_send", { id: "1", message: "again" }),
		).rejects.toThrow(
			"Writer 1 has used all 6 rounds. Take over, or stop it and start a new writer.",
		);
		expect(full.deps.markRoundStart).not.toHaveBeenCalled();
		const retired = harness({
			sessions: [
				row("root", null),
				idleSidekick({
					retired: { at: at(-1), reason: "stopped by Main" },
				}),
			],
			lead: "fusion",
		});
		await expect(
			retired.call("agent_send", { id: "1", message: "again" }),
		).rejects.toThrow("Writer 1 is retired (stopped by Main)");
		// A retired sidekick no longer blocks a new writer, which becomes the next sidekick.
		const next = await retired.call("agent", brief);
		expect(next.sidekick).toBeDefined();
	});

	it("restarts a retired sidekick with a handoff, at most SIDEKICK_MAX_RESTARTS times per request", async () => {
		const failed = (label: string, id: string) =>
			({
				...idleSidekick({
					requestKey: "u1",
					retired: { at: at(-1), reason: "round 2 did not run or report" },
				}),
				id,
				title: label,
				items: [
					{
						kind: "agentMessage",
						id: `${id}-m`,
						text: "Half of --json done; npm test not run.",
					},
				],
			}) as never;
		const once = harness({
			sessions: [row("root", null, { items: userTask }), failed("1", "s")],
			lead: "fusion",
		});
		await once.call("agent", brief);
		const prompt = String(
			JSON.stringify(vi.mocked(once.deps.openTask).mock.calls.at(-1)),
		);
		expect(prompt).toContain("Handoff: you replace writer");
		expect(prompt).toContain("(round 2 did not run or report)");
		expect(prompt).toContain("Half of --json done; npm test not run.");
		expect(prompt).toContain(`Main's brief for you:\\n${brief.brief}`);
		const capped = harness({
			sessions: [
				row("root", null, { items: userTask }),
				failed("1", "s1"),
				failed("2", "s2"),
				failed("3", "s3"),
			],
			lead: "fusion",
		});
		await expect(capped.call("agent", brief)).rejects.toThrow(
			"restarted 2 times for this request",
		);
	});

	it("retires an idle sidekick on stop and stops a working one", async () => {
		const idle = harness({
			sessions: [row("root", null), idleSidekick()],
			lead: "fusion",
		});
		expect(
			await idle.call("agent_send", { id: "1", stop: true }),
		).toMatchObject({
			status: "retired",
		});
		expect(idle.deps.retireSidekick).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ id: "s" }),
			"stopped by Main",
		);
		expect(idle.deps.message).not.toHaveBeenCalled();
		const working = harness({
			sessions: [
				row("root", null),
				{ ...idleSidekick(), turnStatus: "running" } as never,
			],
			lead: "fusion",
			deps: { retireSidekick: vi.fn(async () => "stopping" as const) },
		});
		expect(
			await working.call("agent_send", { id: "1", stop: true }),
		).toMatchObject({
			status: "stopping",
		});
		expect(working.deps.stop).toHaveBeenCalledWith("s");
	});

	it("marks an exploration round: the brief asks for snippets and the round is recorded as explore", async () => {
		const { call, deps, sessions } = harness({
			lead: "fusion",
			sessions: [row("root", null, { items: userTask })],
		});
		await call("agent", { ...brief, explore: true });
		const prompt = vi.mocked(deps.openTask).mock.calls[0]?.[0].prompt;
		expect(prompt).toContain(brief.brief);
		expect(prompt).toContain(SIDEKICK_EXPLORE_NOTE);
		const state = sessions.find((entry) => entry.id === "child-1")?.agentBudget
			?.sidekick as SidekickState;
		expect(state.rounds[0]).toMatchObject({ n: 1, kind: "explore" });
		expect(state.requestKey).toBe("u1");
		// The pair's tuning is recorded for the sidekick's own prompt.
		expect(state.pair?.name).toBe("default");
		// Only the sidekick explores.
		await expect(
			call("agent", {
				role: "researcher",
				title: "r",
				brief: "b",
				explore: true,
			}),
		).rejects.toThrow("explore applies only to your writer");
	});

	it("serves the chat's next user request with a fresh round count", async () => {
		const sessions = [
			row("root", null, { items: userTask }),
			idleSidekick({ round: 6, requestKey: "u0" }),
		];
		const { call, deps } = harness({ sessions, lead: "fusion" });
		const result = await call("agent_send", {
			id: "1",
			message: "The user now wants --yaml too.",
			explore: true,
		});
		expect(result.status).toBe("round 7 (1/6 this turn) started");
		const state = sessions[1]?.agentBudget?.sidekick as SidekickState;
		expect(state).toMatchObject({
			round: 7,
			turnFirstRound: 7,
			turns: 2,
			requestKey: "u1",
		});
		expect(state.rounds.at(-1)).toMatchObject({ n: 7, kind: "explore" });
		const text = vi.mocked(deps.message).mock.calls[0]?.[2];
		expect(text).toMatch(
			/^Round 7 from Main \(1\/6 for the user's new request\)\./,
		);
		expect(text).toContain(SIDEKICK_EXPLORE_NOTE);
		// The same session takes it: no new writer.
		expect(deps.openTask).not.toHaveBeenCalled();
	});

	it("sends a stuck sidekick's next round to the same session, which switches models at its compaction", async () => {
		const sidekick = idleSidekick({
			rounds: [
				{
					n: 1,
					startedAt: at(-10),
					endedAt: at(-5),
					outcome: "finished",
					patchFiles: 1,
					signals: [{ kind: "same-check-failed", detail: "npm test" }],
				},
			],
			pendingSwitch: {
				to: "codex:gpt-6.1-sol",
				reason: "it repeats npm test",
				round: 1,
				at: at(-5),
			},
		});
		Object.assign(sidekick, { listedModelId: "gpt-6-luna", harness: "codex" });
		const { call, deps, sessions } = harness({
			sessions: [row("root", null, { items: userTask }), sidekick],
			lead: "fusion",
			roleModels: {
				writer: { model: "codex:gpt-6-luna" },
				writerEscalation: { model: "codex:gpt-6.1-sol" },
			},
		});
		const result = await call("agent_send", {
			id: "1",
			message: "Make npm test pass: print the exit code in --json.",
		});
		expect(result.status).toBe("round 2/6 started");
		expect(result.model).toContain("continues on codex:gpt-6.1-sol");
		// No retirement and no new writer: the same session takes the round.
		expect(deps.retireSidekick).not.toHaveBeenCalled();
		expect(deps.openTask).not.toHaveBeenCalled();
		expect(vi.mocked(deps.message).mock.calls[0]?.[1]).toBe("s");
		const state = sessions.find((entry) => entry.id === "s")?.agentBudget
			?.sidekick as SidekickState;
		expect(state.pendingSwitch?.to).toBe("codex:gpt-6.1-sol");
		expect(state.round).toBe(2);
	});
});

describe("lead mode fusion: the harness-started exploration", () => {
	const request = {
		requestKey: "u1",
		requestText: "Add a --json flag to the CLI and test it.",
	};

	it("starts a new sidekick on an exploration brief built from the user's request", async () => {
		const { deps, sessions, context, onSidekickRound } = harness({
			lead: "fusion",
			sessions: [row("root", null, { items: userTask })],
		});
		expect(await startHarnessExploration(context, request)).toEqual({
			id: "1",
			round: 1,
		});
		const opened = vi.mocked(deps.openTask).mock.calls[0]?.[0];
		expect(opened).toMatchObject({ placement: "shared", access: "read_write" });
		expect(opened?.prompt.startsWith(HARNESS_EXPLORE_HEADING)).toBe(true);
		expect(opened?.prompt).toContain(
			"Add a --json flag to the CLI and test it.",
		);
		expect(opened?.prompt).toContain(SIDEKICK_EXPLORE_NOTE);
		const state = sessions.find((entry) => entry.id === "child-1")?.agentBudget
			?.sidekick as SidekickState;
		expect(state).toMatchObject({ requestKey: "u1", round: 1 });
		expect(state.rounds[0]?.kind).toBe("explore");
		expect(onSidekickRound).toHaveBeenCalled();
	});

	it("gives an idle sidekick from an earlier request the exploration as its next round", async () => {
		const sidekick = row("s", "root", {
			agentRole: "writer",
			turnStatus: "completed",
			agentSteps: 30,
			taskPlacement: "shared",
			agentBudget: {
				steps: 150,
				minutes: 30,
				tokens: 2_000_000,
				sidekick: {
					...newSidekickState({ tokens: 2_000_000 }, at(-30), {
						requestKey: "u0",
					}),
					rounds: [
						{ n: 1, startedAt: at(-30), endedAt: at(-20), outcome: "finished" },
					],
				},
			},
		});
		const { deps, sessions, context } = harness({
			lead: "fusion",
			sessions: [row("root", null, { items: userTask }), sidekick],
		});
		expect(await startHarnessExploration(context, request)).toEqual({
			id: "1",
			round: 2,
		});
		expect(deps.openTask).not.toHaveBeenCalled();
		const state = sessions[1]?.agentBudget?.sidekick as SidekickState;
		expect(state).toMatchObject({
			round: 2,
			turnFirstRound: 2,
			turns: 2,
			requestKey: "u1",
		});
		expect(state.rounds.at(-1)).toMatchObject({ n: 2, kind: "explore" });
		const text = vi.mocked(deps.message).mock.calls[0]?.[2] ?? "";
		expect(text).toMatch(
			/^Round 2 from Main \(1\/6 for the user's new request\)\./,
		);
		expect(text).toContain(HARNESS_EXPLORE_HEADING);
		expect(text).toContain("Add a --json flag");
	});

	it("starts nothing while the sidekick still works", async () => {
		const sidekick = row("s", "root", {
			agentRole: "writer",
			turnStatus: "running",
			taskState: "working",
			agentBudget: {
				steps: 150,
				minutes: 30,
				tokens: 2_000_000,
				sidekick: newSidekickState({ tokens: 2_000_000 }, at(-3)),
			},
		});
		const { deps, context } = harness({
			lead: "fusion",
			sessions: [row("root", null, { items: userTask }), sidekick],
		});
		expect(await startHarnessExploration(context, request)).toBeNull();
		expect(deps.openTask).not.toHaveBeenCalled();
		expect(deps.message).not.toHaveBeenCalled();
	});
});

describe("lead mode fusion: sidekicks from before the shared checkout, and the lead's own writes", () => {
	const forked = (fields: Partial<Row> = {}) =>
		row("s", "root", {
			agentRole: "writer",
			turnStatus: "completed",
			agentBudget: {
				steps: 150,
				minutes: 30,
				tokens: 2_000_000,
				sidekick: newSidekickState({ tokens: 2_000_000 }, at(-30)),
			},
			agentFork: {
				vmId: "vm-fork",
				sourceVmId: "vm-root",
				bootedAt: at(-30),
			},
			...fields,
		});

	it("retires an idle forked sidekick and gives the brief to a fresh one in the lead's checkout", async () => {
		const { call, deps } = harness({
			lead: "fusion",
			sessions: [row("root", null, { items: userTask }), forked()],
		});
		const result = await call("agent_send", {
			id: "1",
			message: "Add --json and test it.",
		});
		expect(result.status).toContain(
			"ran on a fork from before the shared checkout and is retired",
		);
		expect(deps.retireSidekick).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ id: "s" }),
			"it ran on a fork from before the shared checkout",
		);
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({
				placement: "shared",
				access: "read_write",
				prompt: "Add --json and test it.",
			}),
		);
		expect(deps.message).not.toHaveBeenCalled();
		expect(deps.fork).not.toHaveBeenCalled();
	});

	it("explores a new request with a fresh sidekick instead of a forked one", async () => {
		const { context, deps } = harness({
			lead: "fusion",
			sessions: [row("root", null, { items: userTask }), forked()],
		});
		expect(
			await startHarnessExploration(context, {
				requestKey: "u1",
				requestText: "Add --json.",
			}),
		).toMatchObject({ round: 1 });
		expect(deps.retireSidekick).toHaveBeenCalled();
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ placement: "shared" }),
		);
	});

	it("waits for the lead's writes already running before the round's snapshot, and notes its background commands", async () => {
		const order: string[] = [];
		const sessions = [
			row("root", null),
			row("s", "root", {
				agentRole: "writer",
				turnStatus: "completed",
				taskPlacement: "shared",
				agentBudget: {
					steps: 150,
					minutes: 30,
					tokens: 2_000_000,
					sidekick: newSidekickState({ tokens: 2_000_000 }, at(-10)),
				},
			}),
		];
		const { deps, context } = harness({
			lead: "fusion",
			sessions,
			deps: {
				markRoundStart: vi.fn(async () => {
					order.push("snapshot");
					return "a".repeat(40);
				}),
			},
		});
		const tools = subagentTools({
			...context,
			leadWritesSettled: async () => {
				order.push("writes settled");
			},
			leadBackgroundCommands: () => ["job-7"],
		});
		const result = (await tools.agent_send?.execute?.(
			{ id: "1", message: "Next: add --yaml." } as never,
			{ toolCallId: "c", messages: [] } as never,
		)) as Record<string, unknown>;
		expect(order).toEqual(["writes settled", "snapshot"]);
		expect(result.backgroundCommands).toContain("still running");
		const text = vi.mocked(deps.message).mock.calls[0]?.[2];
		expect(text).toContain(
			"Main has background commands still running in this checkout (job-7)",
		);
	});
});

describe("checkerMode=pair: the checker's judge and worker", () => {
	const routes: FailoverConnection[] = [
		{
			key: "codex",
			label: "Codex",
			kind: "subscription",
			revision: "",
			models: [
				{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", reasoning: ["low", "high"] },
				{ id: "gpt-6-luna", label: "GPT-6 Luna", reasoning: ["low", "high"] },
			],
		},
	];
	/** The review loop's judge, a minute into its 10-minute check. */
	const judge = () =>
		row("c", "root", {
			agentRole: "checker",
			turnStatus: "running",
			harness: "codex",
			listedModelId: "gpt-6.1-sol",
			createdAt: at(-1),
			agentBudget: {
				steps: 60,
				minutes: 10,
				tokens: 800_000,
				checkerPair: "judge",
			},
		});
	const pair = (deps: Partial<SubagentToolDeps> = {}) => {
		const sessions = [
			row("root", null, { items: userTask, listedModelId: "gpt-6.1-sol" }),
			judge(),
		];
		const h = harness({
			sessions,
			parent: sessions[1],
			ancestors: [sessions[0] as Row],
			checkerMode: "pair",
			deps: { routes: vi.fn(async () => routes), ...deps },
		});
		const tools = checkerWorkerTools(h.context);
		const call = (input: unknown) =>
			tools.checker_worker?.execute?.(
				input as never,
				{ toolCallId: "call", messages: [], context: undefined } as never,
			) as Promise<Record<string, unknown>>;
		return { ...h, call };
	};

	it("starts a read-only worker on codex:gpt-6-luna with the judge's brief, most of the judge's time, and waits for its evidence", async () => {
		const takeReport = vi.fn().mockResolvedValueOnce({
			outcome: "completed",
			report: "make test: exit 0\nsrc/cli.ts:12 parses --json",
		});
		const { call, deps } = pair({ takeReport });
		const result = await call({
			title: "Run the suite",
			brief: "Copy /home/user/app to $HOME/work and run make test there.",
		});
		expect(result).toEqual({
			id: "1.1",
			model: "GPT-6 Luna · Codex",
			outcome: "completed",
			report: "make test: exit 0\nsrc/cli.ts:12 parses --json",
		});
		const opened = vi.mocked(deps.openTask).mock.calls[0]?.[0];
		expect(opened).toMatchObject({
			parentSessionId: "c",
			harness: "codex",
			modelId: "gpt-6-luna",
			placement: "shared",
			access: "read_only",
		});
		expect(opened?.prompt).toContain(
			"You are the worker of an independent checker",
		);
		expect(opened?.prompt).toContain(
			"<judge_brief>\nCopy /home/user/app to $HOME/work and run make test there.\n</judge_brief>",
		);
		// Neither the user's request nor anything of the builder's: only the judge's brief.
		expect(opened?.prompt).not.toContain("Add a --json flag");
		// 9 minutes left, less the judge's 2-minute wrap-up; half its tokens.
		expect(deps.saveSpec).toHaveBeenCalledWith("user", "child-1", {
			role: "researcher",
			budget: {
				steps: 75,
				minutes: 7,
				tokens: 400_000,
				priceBasis: "gpt-6.1-sol",
				checkerPair: "worker",
			},
		});
		expect(deps.fork).not.toHaveBeenCalled();
	});

	it("briefs a worker that already reported again, and queues to one still working", async () => {
		const takeReport = vi.fn().mockResolvedValue({
			outcome: "completed",
			report: "rerun: exit 1",
		});
		const { call, deps, sessions } = pair({ takeReport });
		await call({ brief: "Run make test." });
		expect(
			await call({ id: "1.1", brief: "Run tests/edge.sh as well." }),
		).toEqual({
			id: "1.1",
			name: 'research-1 ("Checker worker")',
			status: "message queued: it is working; its report arrives as a message",
		});
		Object.assign(sessions.at(-1) as Row, { turnStatus: "completed" });
		expect(await call({ id: "1.1", brief: "Rerun it." })).toEqual({
			id: "1.1",
			outcome: "completed",
			report: "rerun: exit 1",
		});
		expect(vi.mocked(deps.message).mock.calls.map((entry) => entry[2])).toEqual(
			["Run tests/edge.sh as well.", "Rerun it."],
		);
		await expect(call({ id: "2", brief: "x" })).rejects.toThrow(
			"No worker 2 of yours. Your workers: 1.1 (done).",
		);
	});

	it("starts up to 3 workers at once, splits the worker tokens, and waits for all their reports", async () => {
		const reports: Record<string, string> = {
			"child-1": "w1: exit 0",
			"child-2": "w2: exit 1",
			"child-3": "w3: exit 0",
		};
		const takeReport = vi.fn(async (id: string) =>
			reports[id]
				? { outcome: "completed" as const, report: reports[id] }
				: null,
		);
		const { call, deps } = pair({ takeReport });
		const result = await call({
			workers: [
				{ brief: "Group A in $SCRATCH/w1." },
				{ brief: "Group B in $SCRATCH/w2." },
				{ brief: "Group C in $SCRATCH/w3." },
			],
		});
		expect(result).toEqual({
			workers: [
				{
					id: "1.1",
					model: "GPT-6 Luna · Codex",
					outcome: "completed",
					report: "w1: exit 0",
				},
				{
					id: "1.2",
					model: "GPT-6 Luna · Codex",
					outcome: "completed",
					report: "w2: exit 1",
				},
				{
					id: "1.3",
					model: "GPT-6 Luna · Codex",
					outcome: "completed",
					report: "w3: exit 0",
				},
			],
		});
		expect(deps.openTask).toHaveBeenCalledTimes(3);
		// Half the judge's tokens, shared by three.
		for (const entry of vi.mocked(deps.saveSpec).mock.calls)
			expect(entry[2].budget).toMatchObject({ tokens: 133_333 });
	});

	it("refuses more than 3 live workers", async () => {
		const { call, deps } = pair({ takeReport: vi.fn(async () => null) });
		await expect(
			call({ workers: [1, 2, 3, 4].map((n) => ({ brief: `Group ${n}` })) }),
		).rejects.toThrow("At most 3 workers run at once; 0 still running.");
		expect(deps.openTask).not.toHaveBeenCalled();
		// Two still running: a batch of two more is refused, one more starts.
		const running = pair({ takeReport: vi.fn(async () => null) });
		Object.assign(running.context, { waitDeadlineAt: 0 });
		await running.call({ workers: [{ brief: "a" }, { brief: "b" }] });
		await expect(
			running.call({ workers: [{ brief: "c" }, { brief: "d" }] }),
		).rejects.toThrow("At most 3 workers run at once; 2 still running.");
		await running.call({ brief: "c" });
		expect(running.deps.openTask).toHaveBeenCalledTimes(3);
	});

	it("runs one strong worker on the judge's model, records it, and refuses a second", async () => {
		const takeReport = vi.fn().mockResolvedValue({
			outcome: "completed",
			report: "traced it",
		});
		const { call, deps, sessions } = pair({ takeReport });
		const result = await call({ brief: "Trace the race.", model: "strong" });
		// No roleModels.checker set: the judge's own model.
		expect(result).toMatchObject({ id: "1.1", model: "gpt-6.1-sol" });
		expect(vi.mocked(deps.openTask).mock.calls[0]?.[0]).toMatchObject({
			modelId: "gpt-6.1-sol",
			access: "read_only",
		});
		expect(vi.mocked(deps.saveSpec).mock.calls[0]?.[2].budget).toMatchObject({
			checkerPair: "worker",
			checkerStrong: true,
		});
		Object.assign(sessions.at(-1) as Row, { turnStatus: "completed" });
		await expect(
			call({ brief: "Another hard one.", model: "strong" }),
		).rejects.toThrow("At most 1 strong worker per check (already used).");
		await expect(
			call({
				workers: [{ brief: "a", model: "strong" }, { brief: "b" }],
			}),
		).rejects.toThrow("At most 1 strong worker per check");
		// The cheap worker is still available.
		expect(await call({ brief: "Run make test." })).toMatchObject({
			model: "GPT-6 Luna · Codex",
		});
	});

	it("refuses a worker when the judge's time is nearly gone", async () => {
		const { call, deps, sessions } = pair();
		Object.assign(sessions[1] as Row, { createdAt: at(-7.5) });
		await expect(call({ brief: "Run make test." })).rejects.toThrow(
			"Too little of your time or budget is left for a worker.",
		);
		expect(deps.openTask).not.toHaveBeenCalled();
	});

	it("marks the builder's own checker and the runtime's checker as judges", async () => {
		const { call, deps, context } = harness({ checkerMode: "pair" });
		await call("agent", { role: "checker", title: "Check" });
		expect(vi.mocked(deps.saveSpec).mock.calls[0]?.[2].budget).toMatchObject({
			checkerPair: "judge",
		});
		expect(vi.mocked(deps.openTask).mock.calls[0]?.[0].prompt).toContain(
			"<checker_pair>",
		);
		const started = await startRuntimeSubagent(context, {
			role: "checker",
			title: "Review 1 of 2",
			brief: "runtime brief",
			pair: true,
		});
		expect(started.budget.checkerPair).toBe("judge");
		const single = harness();
		await single.call("agent", { role: "checker", title: "Check" });
		expect(
			vi.mocked(single.deps.saveSpec).mock.calls[0]?.[2].budget,
		).not.toHaveProperty("checkerPair");
		expect(
			vi.mocked(single.deps.openTask).mock.calls[0]?.[0].prompt,
		).not.toContain("<checker_pair>");
	});
});

describe("the lead chooses a child's model (subagentModel=on)", () => {
	const choice = (
		fields: Partial<ThreadModel> & { id: string },
	): ThreadModel => ({
		label: fields.id,
		harness: "api",
		route: "route",
		tier: "balanced",
		reasoning: [],
		speeds: [],
		usable: true,
		...fields,
	});
	const luna = choice({
		id: "gpt-6-luna",
		label: "GPT-6 Luna",
		harness: "codex",
		tier: "fast",
		reasoning: ["low", "medium", "high"],
		defaultReasoning: "medium",
	});
	const opus = choice({
		id: "api/c1/opus",
		label: "Claude Opus 5.5",
		tier: "frontier",
		reasoning: ["low", "high"],
		defaultReasoning: "high",
	});
	const spent = choice({
		id: "api/c2/x",
		label: "Spent",
		usable: false,
		unavailable: "plan used up",
	});
	const here = choice({
		id: "local/openai/gpt-6-luna",
		label: "Luna here",
		reasoning: ["low", "high"],
		defaultReasoning: "low",
	});
	const brief = { role: "researcher", title: "Find it", brief: "Where?" };
	const withModels = (
		models: ThreadModel[],
		extra: Parameters<typeof harness>[0] = {},
	) =>
		harness({
			modelChoice: true,
			deps: { modelChoices: vi.fn(async () => models) },
			...extra,
		});

	it("offers model, reasoning and agent_models only when on", () => {
		const off = harness();
		const offTools = subagentTools(off.context);
		expect(Object.keys(offTools)).toEqual(["agent", "agent_send"]);
		const onTools = subagentTools({ ...off.context, modelChoice: true });
		expect(Object.keys(onTools)).toEqual([
			"agent",
			"agent_send",
			"agent_models",
		]);
		expect(onTools.agent?.description).toContain("agent_models");
		expect(offTools.agent?.description).not.toContain("agent_models");
	});

	it("lists the usable models with cost class and reasoning levels", async () => {
		const { call } = withModels([luna, opus, spent, here]);
		const text = (await call("agent_models", {})) as unknown as string;
		expect(text).toContain(
			"gpt-6-luna | GPT-6 Luna | cheap | reasoning low/medium/high",
		);
		expect(text).toContain("api/c1/opus | Claude Opus 5.5 | costly");
		expect(text).not.toContain("Spent");
		expect(text).not.toContain("local/");
	});

	it("runs the child on the chosen model and reasoning, overriding roleModels for it alone", async () => {
		const { deps, call } = withModels([luna, opus], {
			roleModels: { researcher: { model: "codex:gpt-6-luna", effort: "low" } },
		});
		const result = await call("agent", {
			...brief,
			model: "api/c1/opus",
			reasoning: "low",
		});
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ harness: "api", modelId: "api/c1/opus" }),
		);
		expect(deps.start).toHaveBeenCalledWith(expect.anything(), "child-1", {
			reasoning: "low",
		});
		expect(result.model).toBe("Claude Opus 5.5 · low");
		expect(deps.routes).not.toHaveBeenCalled();
	});

	it("keeps today's behaviour when neither field is passed", async () => {
		const { deps, call } = withModels([luna, opus]);
		const result = await call("agent", brief);
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ modelId: "anthropic/claude-sonnet-5.5" }),
		);
		expect(result.model).toBe("anthropic/claude-sonnet-5.5");
		expect(deps.modelChoices).not.toHaveBeenCalled();
	});

	it("runs the default model at a level asked for alone", async () => {
		const own = choice({
			id: "anthropic/claude-sonnet-5.5",
			label: "Claude Sonnet 5.5",
			reasoning: ["low", "high"],
			defaultReasoning: "low",
		});
		const { deps, call } = withModels([luna, own]);
		const result = await call("agent", { ...brief, reasoning: "high" });
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ modelId: own.id }),
		);
		expect(deps.start).toHaveBeenCalledWith(expect.anything(), "child-1", {
			reasoning: "high",
		});
		expect(result.model).toBe("Claude Sonnet 5.5 · high");
	});

	it("refuses an unknown or unusable model and a missing level without starting anything", async () => {
		const { deps, call } = withModels([luna, spent]);
		await expect(call("agent", { ...brief, model: "gpt-9" })).rejects.toThrow(
			'Unknown model "gpt-9". See agent_models.',
		);
		await expect(call("agent", { ...brief, model: "Spent" })).rejects.toThrow(
			"Spent is not usable now: plan used up. See agent_models.",
		);
		await expect(
			call("agent", { ...brief, model: "gpt-6-luna", reasoning: "max" }),
		).rejects.toThrow(
			'GPT-6 Luna has no reasoning level "max" (it has low, medium, high).',
		);
		await expect(call("agent", { ...brief, reasoning: "low" })).rejects.toThrow(
			"The default model's reasoning levels cannot be read right now",
		);
		expect(deps.openTask).not.toHaveBeenCalled();
	});

	it.each([
		{ level: 1, ancestors: [] as string[] },
		{ level: 2, ancestors: ["root"] },
		{ level: 3, ancestors: ["root", "one"] },
	])(
		"a level $level helper runs on the model and level its parent chose",
		async ({ level, ancestors }) => {
			const ids = ["root", "one", "two"].slice(0, level);
			const sessions = ids.map((id, index) =>
				row(id, ids[index - 1] ?? null, {
					items: index ? [] : userTask,
					turnStatus: "running",
					...(index
						? {
								agentRole: "researcher" as const,
								agentBudget: { steps: 150, minutes: 30, tokens: 2_000_000 },
							}
						: {}),
				}),
			);
			const { deps, call } = withModels([luna, opus], {
				sessions,
				parent: sessions.at(-1),
				ancestors: sessions.filter((entry) => ancestors.includes(entry.id)),
			});
			await call("agent", { ...brief, model: "gpt-6-luna", reasoning: "low" });
			expect(deps.openTask).toHaveBeenCalledWith(
				expect.objectContaining({
					parentSessionId: ids.at(-1),
					harness: "codex",
					modelId: "gpt-6-luna",
				}),
			);
			expect(deps.start).toHaveBeenCalledWith(expect.anything(), "child-1", {
				reasoning: "low",
			});
			expect(vi.mocked(deps.saveSpec).mock.calls[0]?.[2].budget).toMatchObject({
				reasoning: "low",
			});
		},
	);

	it("records the level an inheriting helper runs at: its parent's", async () => {
		const { deps, call } = withModels([luna], { parentReasoning: "high" });
		await call("agent", brief);
		expect(vi.mocked(deps.saveSpec).mock.calls[0]?.[2].budget).toMatchObject({
			reasoning: "high",
		});
		expect(deps.start).toHaveBeenCalledWith(
			expect.anything(),
			"child-1",
			undefined,
		);
	});

	it("starts a Claude plan helper for a cloud lead on another route", async () => {
		const claude = choice({
			id: "claude-code/claude-opus-5-5",
			label: "Claude Opus 5.5 plan",
			reasoning: ["high"],
		});
		const { deps, call } = withModels([luna, claude]);
		await call("agent", { ...brief, model: claude.id, reasoning: "high" });
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ harness: "api", modelId: claude.id }),
		);
	});

	it("refuses a list that cannot be read instead of widening the choice", async () => {
		const { deps, call } = harness({
			modelChoice: true,
			deps: {
				modelChoices: vi.fn(async () => {
					throw new Error("down");
				}),
			},
		});
		await expect(
			call("agent", { ...brief, model: "gpt-6-luna" }),
		).rejects.toThrow("Unknown model");
		expect(deps.openTask).not.toHaveBeenCalled();
	});

	describe("a model that bills an API key", () => {
		const paid = { ...opus, billing: "key" as const, route: "My key" };
		const held = () => [
			...withheldPaidModels([paid], "anthropic/claude-sonnet-5.5", true),
		];
		const card = {
			kind: "userQuestion",
			id: "card",
			...paidModelQuestion(paid),
		};
		const says = (text: string, sentBy = "person") => ({
			kind: "userMessage",
			id: `says-${text}`,
			sentBy,
			text,
		});
		const yes = `Paid model: ${paidModelYes(paid)}`;
		const asking = (stored: unknown[], extra = {}) =>
			withModels([], {
				personCanAnswer: true,
				deps: {
					modelChoices: vi.fn(async () => held()),
					itemsOfKinds: vi.fn(async () => stored),
				},
				...extra,
			});

		it("asks the person instead of starting the helper", async () => {
			const { deps, call } = asking([says("go")]);
			const result = await call("agent", { ...brief, model: paid.id });
			expect(result).toMatchObject({
				asked: true,
				endsTurn: true,
				paidModel: { id: paid.id },
			});
			expect(deps.openTask).not.toHaveBeenCalled();
			expect(deps.itemsOfKinds).toHaveBeenCalledWith("user", "root", [
				"userQuestion",
				"userMessage",
			]);
		});

		it("starts it once the person's own yes is in the chat, on any later turn", async () => {
			const { deps, call } = asking([card, says(yes), says("and tests")]);
			const result = await call("agent", {
				...brief,
				model: paid.id,
				reasoning: "low",
			});
			expect(deps.openTask).toHaveBeenCalledWith(
				expect.objectContaining({ modelId: paid.id }),
			);
			expect(result.model).toBe("Claude Opus 5.5 · low");
		});

		it("takes no one else's yes, and no answer that cannot be read", async () => {
			const other = asking([card, says(yes, "super-agent")]);
			await expect(
				other.call("agent", { ...brief, model: paid.id }),
			).rejects.toThrow("not answered");
			expect(other.deps.openTask).not.toHaveBeenCalled();
			const no = asking([card, says("Paid model: No, stay on my plans")]);
			await expect(
				no.call("agent", { ...brief, model: paid.id }),
			).rejects.toThrow("said no");
			const unread = asking([], {
				deps: {
					modelChoices: vi.fn(async () => held()),
					itemsOfKinds: vi.fn(async () => {
						throw new Error("down");
					}),
				},
			});
			await expect(
				unread.call("agent", { ...brief, model: paid.id }),
			).rejects.toThrow();
			expect(unread.deps.openTask).not.toHaveBeenCalled();
		});

		it("a helper reads the yes from the root chat, and cannot ask itself", async () => {
			const root = row("root", null, { items: [], turnStatus: "running" });
			const one = row("one", "root", {
				items: [],
				turnStatus: "running",
				agentRole: "researcher",
				agentBudget: { steps: 150, minutes: 30, tokens: 2_000_000 },
			});
			const at = (stored: unknown[]) =>
				asking(stored, {
					sessions: [root, one],
					parent: one,
					ancestors: [root],
				});
			await expect(
				at([]).call("agent", { ...brief, model: paid.id }),
			).rejects.toThrow("main agent");
			const agreed = at([card, says(yes)]);
			await agreed.call("agent", { ...brief, model: paid.id });
			expect(agreed.deps.itemsOfKinds).toHaveBeenCalledWith("user", "root", [
				"userQuestion",
				"userMessage",
			]);
			expect(agreed.deps.openTask).toHaveBeenCalled();
		});

		it("where nobody can answer it is refused", async () => {
			const { call } = asking([], { personCanAnswer: false });
			await expect(call("agent", { ...brief, model: paid.id })).rejects.toThrow(
				"billed to an API key",
			);
		});
	});

	it("never gives a cloud lead a computer's model", async () => {
		const { deps, call } = withModels([luna, here]);
		await expect(call("agent", { ...brief, model: here.id })).rejects.toThrow(
			"Unknown model",
		);
		expect(deps.openTask).not.toHaveBeenCalled();
	});

	it("gives a lead on a computer only that computer's models, never a cloud one", async () => {
		const lead = row("root", null, {
			items: userTask,
			listedModelId: "local/openai/gpt-6-luna",
		});
		const { deps, call } = withModels([luna, opus, here], {
			sessions: [lead],
		});
		const text = (await call("agent_models", {})) as unknown as string;
		expect(text).toContain("local/openai/gpt-6-luna");
		expect(text).not.toContain("api/c1/opus");
		expect(text).toContain("This computer's models only");
		await expect(
			call("agent", { ...brief, model: "gpt-6-luna" }),
		).rejects.toThrow("Unknown model");
		await expect(call("agent", { ...brief, model: opus.id })).rejects.toThrow(
			"Unknown model",
		);
		const result = await call("agent", {
			...brief,
			model: here.id,
			reasoning: "high",
		});
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({ harness: "api", modelId: here.id }),
		);
		expect(result.model).toBe("Luna here · high");
	});

	it("keeps the usage-window check and refuses a checker's or a persistent writer's choice", async () => {
		const { deps, call } = withModels([luna]);
		await call("agent", { ...brief, model: "gpt-6-luna" });
		expect(deps.usageWindowsOpen).toHaveBeenCalledWith("user");
		await expect(
			call("agent", { role: "checker", title: "Check", model: "gpt-6-luna" }),
		).rejects.toThrow("checker's model");
		const fusion = withModels([luna], { lead: "fusion" });
		await expect(
			fusion.call("agent", {
				role: "writer",
				title: "Build",
				brief: "Do it",
				model: "gpt-6-luna",
			}),
		).rejects.toThrow("persistent writer keeps its own model");
	});
});
