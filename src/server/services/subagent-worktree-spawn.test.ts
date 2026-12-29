import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionItemId, WorkspaceId } from "#/domain/ids";
import type { SessionItem } from "#/domain/session-item";
import type { SubagentFork } from "#/domain/subagent";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import { localVms } from "./local-vms.testing";
import type { WorkspaceMachines } from "./workspace-machines";

// Real git on a local "VM"; only the database is replaced, by these rows.
const db = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
const get = (id: string) => db.rows.get(id) as AgentSessionRecord | undefined;
const set = (id: string, fields: object) => {
	db.rows.set(id, { ...(db.rows.get(id) as object), ...fields });
	return get(id) as AgentSessionRecord;
};
vi.mock("../adapters/agent-sessions", async (original) => ({
	...(await original<object>()),
	agentSessionMetadataForOwner: async (_user: string, id: string) =>
		db.rows.get(id) ?? null,
	saveAgentSessionProviderRef: async (id: string, providerRef: string) => {
		db.rows.set(id, { ...(db.rows.get(id) as object), providerRef });
		return db.rows.get(id);
	},
}));
vi.mock("../adapters/subagents", async (original) => ({
	...(await original<object>()),
	replaceHelperFork: async (id: string, agentFork: object) => {
		db.rows.set(id, { ...(db.rows.get(id) as object), agentFork });
	},
}));

const { bindPreparedAgentTaskMachine } = await import(
	"./agent-session-machine"
);
const { machinesForAgentSession } = await import(
	"./session-workspace-machines"
);
const { subagentReport } = await import("./subagent-runtime");
const { subagentTools } = await import("./subagent-tools");
type Deps = import("./subagent-tools").SubagentToolDeps;

const vm = WorkspaceId("parent");
let vms: ReturnType<typeof localVms>;
beforeEach(() => {
	vms = localVms();
	db.rows.clear();
	set("root", {
		id: "root",
		userId: "user",
		projectId: "project",
		parentSessionId: null,
		harness: "api",
		listedModelId: "anthropic/claude-sonnet-5.5",
		providerRef: "parent",
		turnStatus: "running",
		taskPlacement: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		items: [],
	});
});
afterEach(() => rmSync(vms.root, { recursive: true, force: true }));

let opened = 0;
const mergeFork = async (id: string, fields: Partial<SubagentFork>) => {
	set(id, { agentFork: { ...get(id)?.agentFork, ...fields } });
};

function lead(
	options: {
		parent?: string;
		off?: boolean;
		deps?: Partial<Deps>;
		signal?: AbortSignal;
	} = {},
) {
	const parent = get(options.parent ?? "root") as AgentSessionRecord;
	const deps = {
		usageWindowsOpen: async () => {},
		ancestors: async () => (options.parent ? [get("root")] : []),
		tree: async () => [...db.rows.values()],
		openTask: vi.fn(async (input: Record<string, string>) => {
			// As the database: another tool call may run meanwhile.
			await new Promise((resolve) => setTimeout(resolve, 5));
			const id = `${parent.id}-${++opened}`;
			return set(id, {
				...parent,
				id,
				parentSessionId: parent.id,
				title: input.title,
				taskPlacement: input.placement,
				turnStatus: "running",
				providerRef: null,
				agentFork: null,
			});
		}),
		saveSpec: async (_user: string, id: string, spec: object) => {
			const { role, budget } = spec as { role: string; budget: object };
			set(id, { agentRole: role, agentBudget: budget });
		},
		fork: vi.fn(async () => ({
			vm: WorkspaceId("own-machine"),
			forkMs: 1,
			cwd: "/x",
			base: "b",
			parentHead: "p",
		})),
		saveProviderRef: async (id: string, providerRef: string) =>
			set(id, { providerRef }),
		mergeFork: vi.fn(mergeFork),
		start: vi.fn(async () => ({})),
		markFailed: async () => {},
		releaseStart: async () => true,
		logStartFailure: () => {},
		sleep: async () => {},
		...options.deps,
	};
	const scoped = machinesForAgentSession(vms.machines, parent);
	const tools = subagentTools({
		machines: vms.machines,
		parent,
		workspace: async () => ({
			machines: scoped,
			vm,
			cwd: parent.agentFork?.worktree ?? vms.parentRepo,
		}),
		signal: options.signal ?? new AbortController().signal,
		deps: deps as unknown as Partial<Deps>,
		...(options.off ? {} : { helperMachine: "worktree" as const }),
	});
	const start = (input: object = {}) =>
		tools.agent?.execute?.(
			{ role: "writer", title: "t", brief: "do it", ...input } as never,
			{ toolCallId: "c", messages: [], context: undefined } as never,
		) as Promise<{ vm: string; taskId: string }>;
	return { start, deps, tools };
}
const worktrees = () =>
	vms.git(vms.parentRepo, "worktree", "list").split("\n").length - 1;

const folders = () =>
	join(vms.homes.get("parent") as string, "ytimesy-worktrees");

describe("where a new writer runs", () => {
	it("shares the parent's machine in a worktree, owning neither the machine nor the checkout", async () => {
		const { start, deps } = lead();
		const { vm: placement, taskId } = await start();
		expect(placement).toBe("worktree");
		expect(deps.fork).not.toHaveBeenCalled();
		expect(deps.openTask).toHaveBeenCalledWith(
			expect.objectContaining({
				placement: "shared",
				access: "read_write",
				worktreeWriter: true,
			}),
		);
		const child = get(taskId);
		expect(child).toMatchObject({
			providerRef: "parent",
			agentFork: { vmId: "parent", sourceVmId: "parent" },
		});
		expect(existsSync(child?.agentFork?.worktree ?? "")).toBe(true);
	});

	it("runs no command and gets its own machine with the switch off or when the lead asks", async () => {
		const exec = vi.spyOn(vms.machines, "exec");
		const off = lead({ off: true });
		expect((await off.start()).vm).toBe("fork");
		const asked = lead();
		expect((await asked.start({ separate_machine: true })).vm).toBe("fork");
		expect(asked.deps.fork).toHaveBeenCalledTimes(1);
		expect(exec).not.toHaveBeenCalled();
		expect(worktrees()).toBe(0);
	});

	it("holds the limit when all start in the same step: eight share the machine, the ninth is refused", async () => {
		const { start, deps } = lead();
		const placed = await Promise.allSettled(
			Array.from({ length: 10 }, () => start()),
		);
		const started = placed.filter((entry) => entry.status === "fulfilled");
		expect(started.map((entry) => entry.value.vm)).toEqual(
			Array.from({ length: 8 }, () => "worktree"),
		);
		expect(String(placed.find((e) => e.status === "rejected")?.reason)).toMatch(
			/already have 8 running agents \(at most 8\)/,
		);
		expect(deps.openTask).toHaveBeenCalledTimes(8);
		expect(worktrees()).toBe(8);
	}, 30_000);

	it("gives a failed start's place back", async () => {
		const broken = lead({
			deps: {
				openTask: (async () => {
					throw new Error("no database");
				}) as never,
			},
		});
		await Promise.allSettled(Array.from({ length: 8 }, () => broken.start()));
		expect((await lead().start()).vm).toBe("worktree");
	}, 30_000);

	it("lets the lead run eight at once on the shared machine, four where each needs its own", async () => {
		const running = (count: number) => {
			for (let index = 0; index < count; index++)
				set(`busy-${index}`, {
					...(get("root") as AgentSessionRecord),
					id: `busy-${index}`,
					title: "Look",
					parentSessionId: "root",
					agentRole: "researcher",
					agentBudget: { steps: 150, minutes: 30, tokens: 2_000_000 },
					taskPlacement: "shared",
				});
		};
		running(4);
		await expect(lead({ off: true }).start()).rejects.toThrow("at most 4");
		expect((await lead().start()).vm).toBe("worktree");
		running(7);
		await expect(lead().start()).rejects.toThrow("at most 8");
	});

	it("falls back to its own machine when memory is short or the worktree cannot be made", async () => {
		const real = vms.machines.exec;
		const spy = vi.spyOn(vms.machines, "exec");
		spy.mockImplementation(async (id, command, timeout) =>
			command.includes("MemAvailable")
				? { exitCode: 0, stdout: "MemAvailable: 400000 kB\n", stderr: "" }
				: real(id, command, timeout),
		);
		expect((await lead().start()).vm).toBe("fork");
		spy.mockImplementation(async (id, command, timeout) =>
			command.includes("worktree add")
				? { exitCode: 1, stdout: "", stderr: "No space left on device" }
				: real(id, command, timeout),
		);
		expect((await lead().start()).vm).toBe("fork");
		expect(worktrees()).toBe(0);
	});

	it("leaves no worktree behind when the writer never started", async () => {
		const failing = async () => {
			throw new Error("no");
		};
		await expect(
			lead({ deps: { openTask: failing } as never }).start(),
		).rejects.toThrow();
		await expect(
			lead({ deps: { start: failing } as never }).start(),
		).rejects.toThrow();
		expect(worktrees()).toBe(0);
	});

	it("stopped while its worktree is made, starts nothing elsewhere; the next start clears what was left", async () => {
		const real = vms.machines.exec;
		const stop = new AbortController();
		const spy = vi.spyOn(vms.machines, "exec");
		spy.mockImplementation(async (id, command, timeout) => {
			const result = await real(id, command, timeout);
			if (!command.includes("worktree add")) return result;
			// The machine finishes the command; its answer is never heard.
			stop.abort(new Error("Turn ownership or cancellation state changed."));
			throw stop.signal.reason;
		});
		const cut = lead({ signal: stop.signal });
		await expect(cut.start()).rejects.toThrow(/cancellation/);
		expect(cut.deps.openTask).not.toHaveBeenCalled();
		expect(cut.deps.fork).not.toHaveBeenCalled();
		spy.mockImplementation(real);
		expect(worktrees()).toBe(1);

		// Too young to tell from one another start is making right now.
		await lead().start();
		expect(worktrees()).toBe(2);
		const age = () => {
			for (const folder of readdirSync(folders()))
				utimesSync(join(folders(), folder), 0, 0);
		};
		age();
		await lead().start();
		// The unrecorded one went; both writers' own stay.
		expect(worktrees()).toBe(2);
		for (const row of db.rows.values()) {
			const own = (row as AgentSessionRecord).agentFork?.worktree;
			if (own) expect(existsSync(own)).toBe(true);
		}
	});

	it("never clears an unrecorded folder that holds work", async () => {
		const { taskId } = await lead().start();
		const worktree = get(taskId)?.agentFork?.worktree as string;
		writeFileSync(join(worktree, "only-copy.ts"), "work\n");
		db.rows.delete(taskId);
		for (const folder of readdirSync(folders()))
			utimesSync(join(folders(), folder), 0, 0);
		await lead().start();
		expect(existsSync(join(worktree, "only-copy.ts"))).toBe(true);
	});

	it("offers separate_machine only with the switch on", () => {
		const shape = (tools: ReturnType<typeof lead>["tools"]) =>
			Object.keys(
				(tools.agent as unknown as { inputSchema: { shape: object } })
					.inputSchema.shape,
			);
		expect(shape(lead().tools)).toContain("separate_machine");
		expect(shape(lead({ off: true }).tools)).not.toContain("separate_machine");
		const text = (tools: ReturnType<typeof lead>["tools"]) =>
			JSON.stringify([
				tools.agent?.description,
				(
					tools.agent as unknown as {
						inputSchema: { shape: { role: { description: string } } };
					}
				).inputSchema.shape.role.description,
			]);
		expect(text(lead({ off: true }).tools)).toMatch(/fork of your VM/);
		expect(text(lead().tools)).not.toMatch(/fork of your VM/);
	});
});

describe("a stopped writer's worktree", () => {
	const minutesAgo = (minutes: number) =>
		new Date(Date.now() - minutes * 60_000).toISOString();
	/** A writer stopped (no report) with unfinished work in its folder. */
	async function stopped(fields: object = {}) {
		const { taskId } = await lead().start();
		const worktree = get(taskId)?.agentFork?.worktree as string;
		writeFileSync(join(worktree, "half.ts"), "half done\n");
		set(taskId, { turnStatus: "idle", updatedAt: minutesAgo(30), ...fields });
		return { taskId, worktree };
	}

	it("goes when the lead starts another writer, its unfinished work saved and restored on a resume", async () => {
		const { taskId, worktree } = await stopped();
		await lead().start();
		expect(existsSync(worktree)).toBe(false);
		expect(worktrees()).toBe(1);
		expect(get(taskId)?.agentFork?.patch?.files).toEqual(["half.ts"]);
		expect(existsSync(join(vms.parentRepo, "half.ts"))).toBe(false);

		const machines = {
			...vms.machines,
			ensureRunning: async (id: string) => id,
		} as unknown as WorkspaceMachines;
		await bindPreparedAgentTaskMachine(
			machinesForAgentSession(machines, get(taskId) as AgentSessionRecord),
			{
				userId: "user",
				projectId: "project",
				task: get(taskId) as AgentSessionRecord,
			},
		);
		expect(readFileSync(join(worktree, "half.ts"), "utf8")).toBe("half done\n");
	});

	it("stays while it works, was stopped just now, or came back meanwhile", async () => {
		const working = await stopped({ turnStatus: "running" });
		const recent = await stopped({ updatedAt: minutesAgo(1) });
		const back = await stopped();
		await lead({
			deps: {
				tree: async () => {
					const rows = [...db.rows.values()];
					// Read again before removal: a message started its next turn.
					set(back.taskId, { turnStatus: "running" });
					return rows;
				},
			} as never,
		}).start();
		for (const { worktree } of [working, recent, back])
			expect(existsSync(join(worktree, "half.ts"))).toBe(true);
	});

	it("stays when its work or the record of it could not be saved", async () => {
		const { taskId, worktree } = await stopped();
		await lead({
			deps: {
				mergeFork: async (id: string, fields: Partial<SubagentFork>) => {
					if (id === taskId) throw new Error("database away");
					await mergeFork(id, fields);
				},
			} as never,
		}).start();
		expect(existsSync(join(worktree, "half.ts"))).toBe(true);
	});
});

describe("a worktree writer's own helpers", () => {
	it("see and copy that writer's files, not the root chat's", async () => {
		const { taskId } = await lead().start();
		const writer = get(taskId)?.agentFork?.worktree as string;
		writeFileSync(join(writer, "wip.ts"), "wip\n");
		const own = lead({ parent: taskId });
		const reader = await own.start({ role: "reviewer" });
		expect(get(reader.taskId)?.agentFork).toEqual({ worktree: writer });
		const nested = get((await own.start()).taskId)?.agentFork?.worktree ?? "";
		expect(nested).not.toBe(writer);
		expect(existsSync(join(nested, "wip.ts"))).toBe(true);
		// A copy of the machine would hold the wrong checkout: refused instead.
		await expect(own.start({ separate_machine: true })).rejects.toThrow(
			/Do this work yourself/,
		);
		expect(own.deps.fork).not.toHaveBeenCalled();
	});
});

describe("a worktree writer's report and return", () => {
	const items = (extra: SessionItem[] = []): SessionItem[] => [
		{ kind: "userMessage", id: SessionItemId("u"), text: "do it" },
		...extra,
	];
	const report = (taskId: string, extra?: SessionItem[], deps: object = {}) =>
		subagentReport({
			machines: vms.machines,
			session: get(taskId) as AgentSessionRecord,
			items: items(extra),
			outcome: "finished",
			text: "Done.",
			deps: {
				ancestors: async () => [get("root") as AgentSessionRecord],
				tree: async () => [...db.rows.values()] as AgentSessionRecord[],
				mergeFork,
				...deps,
			},
		});
	const bind = (machines: WorkspaceMachines, taskId: string) =>
		bindPreparedAgentTaskMachine(machines, {
			userId: "user",
			projectId: "project",
			task: get(taskId) as AgentSessionRecord,
		});
	async function started() {
		const { taskId } = await lead().start();
		const worktree = get(taskId)?.agentFork?.worktree as string;
		writeFileSync(join(worktree, "b.ts"), "b\n");
		const destroy = vi.fn();
		const machines = {
			...vms.machines,
			ensureRunning: async (id: string) => id,
			destroy,
		} as unknown as WorkspaceMachines;
		return { taskId, worktree, machines, destroy };
	}

	it("hands over the patch, removes the worktree and never the machine; a message brings it back in place", async () => {
		const { taskId, worktree, machines, destroy } = await started();
		expect(await report(taskId)).toMatch(/Patch: .*1\.patch \(1 files, \+1/);
		expect(existsSync(worktree)).toBe(false);
		expect(existsSync(join(vms.parentRepo, "a.ts"))).toBe(true);
		expect(existsSync(join(vms.parentRepo, "b.ts"))).toBe(false);

		// Bound through the writer's own scoped machines, as a turn does.
		const bound = await bind(
			machinesForAgentSession(machines, get(taskId) as AgentSessionRecord),
			taskId,
		);
		expect(bound).toMatchObject({
			providerRef: "parent",
			parentCwd: vms.parentRepo,
		});
		expect(existsSync(join(worktree, "b.ts"))).toBe(true);
		expect(destroy).not.toHaveBeenCalled();
	});

	it("hands over its work after the machine came back under a new id, and a stopped one's folder still goes", async () => {
		const { taskId, worktree, machines } = await started();
		vms.homes.set("restored", vms.homes.get("parent") as string);
		const restored = {
			...machines,
			restoreRetainedSession: async () => "restored",
		} as unknown as WorkspaceMachines;
		await bind(restored, taskId);
		set("root", { providerRef: "restored" });
		expect(get(taskId)?.providerRef).toBe("restored");
		// The old machine is gone: anything still asked of it fails.
		const real = vms.machines.exec;
		vi.spyOn(vms.machines, "exec").mockImplementation(async (id, ...rest) => {
			if (id === "parent") throw new Error("The machine is gone.");
			return real(id, ...rest);
		});
		expect(await report(taskId)).toMatch(/Patch: .*1\.patch \(1 files, \+1/);
		expect(existsSync(worktree)).toBe(false);
	});

	it("keeps the worktree when the export failed, the record was not saved, or work still runs there", async () => {
		const { taskId, worktree } = await started();
		const failed = await report(taskId, [], {
			transfer: async () => {
				throw new Error("export broke");
			},
		});
		expect(failed).toContain("export broke");
		expect(existsSync(worktree)).toBe(true);
		await report(taskId, [], {
			mergeFork: async () => {
				throw new Error("database away");
			},
		});
		expect(existsSync(worktree)).toBe(true);
		const helper = await lead({ parent: taskId }).start({ role: "reviewer" });
		await report(taskId);
		expect(existsSync(worktree)).toBe(true);
		set(helper.taskId, { turnStatus: "idle", taskState: "completed" });
		await report(taskId);
		expect(existsSync(worktree)).toBe(false);
	});
});
