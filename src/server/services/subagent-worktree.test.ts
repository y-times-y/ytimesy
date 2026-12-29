import { execFile } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { localVms } from "./local-vms.testing";
import { machinesForAgentSession } from "./session-workspace-machines";
import {
	addWriterWorktree,
	ensureWriterWorktree,
	isWriterWorktreePath,
	parseSharedMachineProbe,
	removeWriterWorktree,
	SHARED_MACHINE_PROBE,
	sharedMachineRefusal,
	WORKTREE_WRITERS_PER_MACHINE,
	type WriterWorktree,
} from "./subagent-worktree";
import {
	applyWriterPatchToParent,
	transferWriterPatch,
} from "./subagent-writer";
import type { WorkspaceMachines } from "./workspace-machines";

/** The temporary folder localVms made for this test: the only thing deleted. */
let cleanup: string | undefined;
afterEach(() => {
	if (cleanup) rmSync(cleanup, { recursive: true, force: true });
	cleanup = undefined;
});

const parentVm = WorkspaceId("parent");

/** localVms whose commands are real processes that overlap (its own exec blocks the event loop). */
function setup() {
	const vms = localVms();
	cleanup = vms.root;
	const home = vms.homes.get("parent") as string;
	const machines = {
		...vms.machines,
		exec: (_vm: string, command: string) =>
			new Promise((resolve) => {
				execFile(
					"bash",
					["-c", command],
					{ cwd: home, env: { ...process.env, HOME: home } },
					(error, stdout, stderr) =>
						resolve({
							exitCode: error ? Number(error.code) || 1 : 0,
							stdout,
							stderr,
						}),
				);
			}),
	} as unknown as WorkspaceMachines;
	const add = async () => {
		const made = await addWriterWorktree({
			machines,
			vm: parentVm,
			cwd: vms.parentRepo,
		});
		if ("refused" in made) throw new Error(`refused: ${made.refused}`);
		return made;
	};
	const transfer = (label: string, made: WriterWorktree) =>
		transferWriterPatch({
			machines,
			forkVm: parentVm,
			parentVm,
			label,
			base: made.base,
			parentHead: made.parentHead,
			forkCwd: made.worktree,
		});
	const remove = (made: WriterWorktree, keepBranch: boolean) =>
		removeWriterWorktree({
			machines,
			vm: parentVm,
			worktree: made.worktree,
			branch: made.branch,
			keepBranch,
		});
	const state = () => ({
		head: vms.git(vms.parentRepo, "rev-parse", "HEAD"),
		branch: vms.git(vms.parentRepo, "branch", "--show-current"),
		status: vms.git(vms.parentRepo, "status", "--porcelain"),
		staged: vms.git(vms.parentRepo, "diff", "--cached"),
	});
	return { ...vms, home, machines, add, transfer, remove, state };
}

describe("writers sharing their parent's machine (real git, real processes)", () => {
	it("carries the parent's uncommitted work and leaves its checkout untouched until the patch is applied", async () => {
		const vms = setup();
		writeFileSync(join(vms.parentRepo, "draft.ts"), "draft\n");
		writeFileSync(join(vms.parentRepo, "a.ts"), "export const a = 5;\n");
		writeFileSync(join(vms.parentRepo, "staged.ts"), "staged\n");
		vms.git(vms.parentRepo, "add", "staged.ts");
		const before = vms.state();
		const made = await vms.add();
		expect(made.worktree.startsWith(realpathSync(vms.parentRepo))).toBe(false);
		expect(isWriterWorktreePath(made.worktree)).toBe(true);
		expect(readFileSync(join(made.worktree, "draft.ts"), "utf8")).toBe(
			"draft\n",
		);
		expect(readFileSync(join(made.worktree, "a.ts"), "utf8")).toContain("= 5");
		expect(vms.git(made.worktree, "status", "--porcelain")).toBe("");
		expect(vms.state()).toEqual(before);

		writeFileSync(join(made.worktree, "b.ts"), "export const b = 1;\n");
		const patch = await vms.transfer("1", made);
		// Only the writer's own change: never the parent's uncommitted work.
		expect(patch).toMatchObject({
			files: ["b.ts"],
			ref: "refs/ytimesy/agents/1",
		});
		expect(vms.state()).toEqual(before);
		expect(existsSync(join(vms.parentRepo, "b.ts"))).toBe(false);
		await expect(
			applyWriterPatchToParent({
				machines: vms.machines,
				parentVm,
				patchPath: patch?.path as string,
			}),
		).resolves.toEqual({ applied: true });
		expect(readFileSync(join(vms.parentRepo, "b.ts"), "utf8")).toContain("b");
		expect(readFileSync(join(vms.parentRepo, "draft.ts"), "utf8")).toBe(
			"draft\n",
		);
	});

	it("runs two writers at once: different files both apply, the same line is reported as a conflict", async () => {
		const vms = setup();
		const [one, two] = await Promise.all([vms.add(), vms.add()]);
		expect(one.worktree).not.toBe(two.worktree);
		const edit = (made: WriterWorktree, own: string) =>
			vms.machines.exec(
				parentVm,
				`cd '${made.worktree}' && for i in 1 2 3 4 5; do echo ${own}$i >> ${own}.ts; git add -A; git commit -qm "${own} $i"; done; printf 'line 1\\n${own}\\nline 3\\n' > shared.ts`,
			);
		const results = await Promise.all([edit(one, "one"), edit(two, "two")]);
		expect(results.map((result) => result.exitCode)).toEqual([0, 0]);
		expect(readFileSync(join(one.worktree, "shared.ts"), "utf8")).toContain(
			"one",
		);
		expect(existsSync(join(one.worktree, "two.ts"))).toBe(false);
		const [first, second] = await Promise.all([
			vms.transfer("1", one),
			vms.transfer("2", two),
		]);
		expect(first?.files).toEqual(["one.ts", "shared.ts"]);
		expect(second?.files).toEqual(["shared.ts", "two.ts"]);
		const apply = (path?: string) =>
			applyWriterPatchToParent({
				machines: vms.machines,
				parentVm,
				patchPath: path as string,
			});
		await expect(apply(first?.path)).resolves.toEqual({ applied: true });
		const conflict = await apply(second?.path);
		expect(conflict).toMatchObject({ applied: false });
		expect((conflict as { reason: string }).reason).toContain("shared.ts");
		// Nothing of the refused patch landed, and no conflict markers.
		expect(existsSync(join(vms.parentRepo, "two.ts"))).toBe(false);
		expect(readFileSync(join(vms.parentRepo, "shared.ts"), "utf8")).toBe(
			"line 1\none\nline 3\n",
		);
	});

	it("applies the patches of writers that finish at the same moment, waiting out another git command", async () => {
		const vms = setup();
		const made = await Promise.all([vms.add(), vms.add(), vms.add()]);
		const patches = await Promise.all(
			made.map((entry, index) => {
				writeFileSync(join(entry.worktree, `own-${index}.ts`), "own\n");
				return vms.transfer(String(index + 1), entry);
			}),
		);
		// The parent's own git command holds the index for a moment.
		const lock = join(vms.parentRepo, ".git/index.lock");
		writeFileSync(lock, "");
		setTimeout(() => rmSync(lock), 700);
		const applied = await Promise.all(
			patches.map((patch) =>
				applyWriterPatchToParent({
					machines: vms.machines,
					parentVm,
					patchPath: patch?.path as string,
				}),
			),
		);
		expect(applied).toEqual(made.map(() => ({ applied: true })));
		expect(
			made.every((_, index) =>
				existsSync(join(vms.parentRepo, `own-${index}.ts`)),
			),
		).toBe(true);
	});

	it("removes only its own worktree, keeping the parent's checkout and a sibling's", async () => {
		const vms = setup();
		const [one, two] = await Promise.all([vms.add(), vms.add()]);
		writeFileSync(join(one.worktree, "b.ts"), "b\n");
		const before = vms.state();
		await vms.transfer("1", one);
		expect(await vms.remove(one, true)).toBe(true);
		expect(existsSync(one.worktree)).toBe(false);
		expect(existsSync(two.worktree)).toBe(true);
		expect(vms.git(two.worktree, "status", "--porcelain")).toBe("");
		expect(vms.state()).toEqual(before);
		// The work stays reachable after its worktree is gone.
		expect(vms.git(vms.parentRepo, "show", "refs/ytimesy/agents/1:b.ts")).toBe(
			"b",
		);
	});

	it("adds and removes worktrees side by side without one breaking another", async () => {
		const vms = setup();
		const first = await Promise.all([vms.add(), vms.add(), vms.add()]);
		const mixed = await Promise.all([
			...first.map((made) => vms.remove(made, false)),
			vms.add().then((made) => existsSync(join(made.worktree, "a.ts"))),
			vms.add().then((made) => existsSync(join(made.worktree, "a.ts"))),
			vms.add().then((made) => existsSync(join(made.worktree, "a.ts"))),
		]);
		expect(mixed).toEqual([true, true, true, true, true, true]);
		expect(
			vms.git(vms.parentRepo, "worktree", "list").split("\n"),
		).toHaveLength(4);
	});

	// The machine here only records: a wrong guard must never reach a shell.
	it.each([
		"/home/user/repo",
		"/home/user",
		"/",
		"/home/user/ytimesy-worktrees",
		"/home/user/ytimesy-worktrees/../repo",
		"/home/user/ytimesy-worktrees/0b6c5cf0-0000-4000-8000-000000000000",
		"/home/user/ytimesy-worktrees/0b6c5cf0-0000-4000-8000-000000000000/..",
		"/home/user/ytimesy-worktrees/0b6c5cf0-0000-4000-8000-000000000000/../../repo",
	])(
		"runs no command for a path that is not a helper's worktree: %s",
		async (worktree) => {
			const exec = vi.fn();
			expect(isWriterWorktreePath(worktree)).toBe(false);
			expect(
				await removeWriterWorktree({
					machines: { exec } as unknown as WorkspaceMachines,
					vm: parentVm,
					worktree,
					branch: "ytimesy/helper-0b6c5cf0-0000-4000-8000-000000000000",
					keepBranch: false,
				}),
			).toBe(false);
			expect(exec).not.toHaveBeenCalled();
		},
	);

	it("reports a failed export and leaves the work where it is", async () => {
		const vms = setup();
		const made = await vms.add();
		writeFileSync(join(made.worktree, "b.ts"), "only copy\n");
		// A stale lock: git add in the worktree fails, as after a killed command.
		const lock = `${vms.git(made.worktree, "rev-parse", "--path-format=absolute", "--git-dir")}/index.lock`;
		writeFileSync(lock, "");
		await expect(vms.transfer("1", made)).rejects.toThrow(/could not be/);
		expect(readFileSync(join(made.worktree, "b.ts"), "utf8")).toBe(
			"only copy\n",
		);
		rmSync(lock);
		expect((await vms.transfer("1", made))?.files).toEqual(["b.ts"]);
	});

	describe("resume", () => {
		const removed = async (applied: boolean) => {
			const vms = setup();
			const made = await vms.add();
			writeFileSync(join(made.worktree, "b.ts"), "first round\n");
			const patch = await vms.transfer("1", made);
			if (applied)
				await applyWriterPatchToParent({
					machines: vms.machines,
					parentVm,
					patchPath: patch?.path as string,
				});
			await vms.remove(made, true);
			const again = await ensureWriterWorktree({
				machines: vms.machines,
				vm: parentVm,
				cwd: vms.parentRepo,
				record: { ...made, patch },
			});
			return { vms, made, again };
		};

		it("keeps a worktree that is still there", async () => {
			const vms = setup();
			const made = await vms.add();
			writeFileSync(join(made.worktree, "b.ts"), "going\n");
			expect(
				await ensureWriterWorktree({
					machines: vms.machines,
					vm: parentVm,
					cwd: vms.parentRepo,
					record: made,
				}),
			).toBeNull();
			expect(readFileSync(join(made.worktree, "b.ts"), "utf8")).toBe("going\n");
		});

		it("restores the writer's own work at the same path when the parent has not applied it", async () => {
			const { made, again } = await removed(false);
			expect(again).toMatchObject({
				worktree: made.worktree,
				base: made.base,
				parentHead: made.parentHead,
			});
			expect(readFileSync(join(made.worktree, "b.ts"), "utf8")).toBe(
				"first round\n",
			);
		});

		it("starts from the parent's checkout when the parent applied it, so the next patch holds only new work", async () => {
			const { vms, made, again } = await removed(true);
			expect(again?.worktree).toBe(made.worktree);
			expect(again?.base).not.toBe(made.base);
			writeFileSync(join(made.worktree, "c.ts"), "second round\n");
			const patch = await vms.transfer("1", again as WriterWorktree);
			expect(patch?.files).toEqual(["c.ts"]);
		});

		it("starts afresh when the machine holds neither the worktree nor its branch", async () => {
			const vms = setup();
			const made = await vms.add();
			await vms.remove(made, false);
			const again = await ensureWriterWorktree({
				machines: vms.machines,
				vm: parentVm,
				cwd: vms.parentRepo,
				record: made,
			});
			expect(again?.worktree).toBe(made.worktree);
			expect(existsSync(join(made.worktree, "a.ts"))).toBe(true);
		});
	});

	it("gives the writer its own copy of installed packages, whose workspace links lead to its own sources", async () => {
		const vms = setup();
		const repo = vms.parentRepo;
		writeFileSync(join(repo, ".gitignore"), "node_modules/\n.env\n");
		writeFileSync(join(repo, "pnpm-lock.yaml"), "lock\n");
		writeFileSync(join(repo, ".env"), "KEY=1\n");
		mkdirSync(join(repo, "packages/lib"), { recursive: true });
		writeFileSync(join(repo, "packages/lib/index.js"), "parent\n");
		mkdirSync(join(repo, "node_modules/dep"), { recursive: true });
		writeFileSync(join(repo, "node_modules/dep/index.js"), "dep\n");
		symlinkSync("../packages/lib", join(repo, "node_modules/lib"));
		const made = await vms.add();
		const at = (path: string) => join(made.worktree, path);
		expect(readFileSync(at("node_modules/dep/index.js"), "utf8")).toBe("dep\n");
		expect(readFileSync(at(".env"), "utf8")).toBe("KEY=1\n");
		writeFileSync(at("packages/lib/index.js"), "writer\n");
		expect(readFileSync(at("node_modules/lib/index.js"), "utf8")).toBe(
			"writer\n",
		);
		// An install in the worktree replaces files; the parent keeps its own.
		rmSync(at("node_modules/dep"), { recursive: true });
		expect(readFileSync(join(repo, "node_modules/dep/index.js"), "utf8")).toBe(
			"dep\n",
		);
		expect((await vms.transfer("1", made))?.files).toEqual([
			"packages/lib/index.js",
		]);
	});

	/** Packages whose copy takes `seconds`: a `cp` of our own first on PATH. */
	const slowCopy = (vms: ReturnType<typeof setup>, seconds: number) => {
		const repo = vms.parentRepo;
		writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
		mkdirSync(join(repo, "node_modules/dep"), { recursive: true });
		writeFileSync(join(repo, "node_modules/dep/index.js"), "dep\n");
		const bin = join(vms.home, "slow-bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "cp"),
			`#!/bin/bash\n[ "$1" != -al ] || sleep ${seconds}\nexec /bin/cp "$@"\n`,
			{ mode: 0o755 },
		);
		const exec = vms.machines.exec;
		vi.spyOn(vms.machines, "exec").mockImplementation((id, command, timeout) =>
			exec(id, `export PATH=${bin}:$PATH\n${command}`, timeout),
		);
	};

	it("does not wait for a slow copy of packages; they arrive later", async () => {
		const vms = setup();
		slowCopy(vms, 10);
		const started = Date.now();
		const made = await vms.add();
		expect(Date.now() - started).toBeLessThan(9_900);
		const modules = join(made.worktree, "node_modules/dep/index.js");
		const copying = join(made.worktree, "../copying-packages");
		expect(existsSync(modules)).toBe(false);
		expect(existsSync(copying)).toBe(true);
		await vi.waitFor(() => expect(existsSync(copying)).toBe(false), 10_000);
		expect(existsSync(modules)).toBe(true);
	}, 30_000);

	it("removed while packages still arrive, leaves nothing and nothing comes back", async () => {
		const vms = setup();
		slowCopy(vms, 9);
		const made = await vms.add();
		expect(await vms.remove(made, false)).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 2_500));
		expect(existsSync(join(made.worktree, ".."))).toBe(false);
	}, 30_000);

	it("repeated by the connection, answers the same worktree; half-made, makes it afresh", async () => {
		const vms = setup();
		const exec = vms.machines.exec;
		let half = false;
		vi.spyOn(vms.machines, "exec").mockImplementation(
			async (id, command, timeout) => {
				if (!command.includes("worktree add"))
					return exec(id, command, timeout);
				if (half) {
					// Cut off right after git made it, before it was recorded.
					await exec(
						id,
						command.replace(/printf 'ytimesy-worktree[^\n]*/, "exit 1"),
						timeout,
					);
					return exec(id, command, timeout);
				}
				const first = await exec(id, command, timeout);
				expect(await exec(id, command, timeout)).toEqual(first);
				return first;
			},
		);
		const whole = await vms.add();
		half = true;
		const again = await vms.add();
		for (const made of [whole, again])
			expect(existsSync(join(made.worktree, "a.ts"))).toBe(true);
	});

	it("that could not be made leaves no folder, record or branch", async () => {
		const vms = setup();
		const exec = vms.machines.exec;
		vi.spyOn(vms.machines, "exec").mockImplementation((id, command, timeout) =>
			exec(
				id,
				command.replace(/printf 'ytimesy-worktree[^\n]*/, "exit 1"),
				timeout,
			),
		);
		await expect(vms.add()).rejects.toThrow("could not be made");
		expect(readdirSync(join(vms.home, "ytimesy-worktrees"))).toEqual([]);
		expect(vms.git(vms.parentRepo, "branch", "--list", "ytimesy/*")).toBe("");
		expect(
			vms.git(vms.parentRepo, "worktree", "list").split("\n"),
		).toHaveLength(1);
	});

	it("refuses a repository a worktree cannot hold, leaving nothing behind", async () => {
		const vms = setup();
		const attempt = () =>
			addWriterWorktree({
				machines: vms.machines,
				vm: parentVm,
				cwd: vms.parentRepo,
			});
		writeFileSync(join(vms.parentRepo, ".gitmodules"), "");
		expect(await attempt()).toEqual({ refused: "submodules" });
		rmSync(join(vms.parentRepo, ".gitmodules"));
		mkdirSync(join(vms.home, "second/.git"), { recursive: true });
		expect(await attempt()).toEqual({ refused: "several-repositories" });
		expect(existsSync(join(vms.home, "ytimesy-worktrees"))).toBe(false);
		expect(
			vms.git(vms.parentRepo, "worktree", "list").split("\n"),
		).toHaveLength(1);
	});
});

describe("what a session sees as its repository", () => {
	const session = (fields: object) =>
		({ id: "child", taskPlacement: "shared", ...fields }) as never;
	const NOTE = "/tmp/ytimesy-project-cwd";
	it("is the worktree for its writer, the parent's checkout for everyone else", async () => {
		const vms = setup();
		const made = await vms.add();
		const seen = async (fields: object, from = vms.machines) =>
			(
				await machinesForAgentSession(from, session(fields)).readTextFile(
					parentVm,
					NOTE,
				)
			)?.trim();
		const writer = { agentRole: "writer", agentFork: made };
		expect(await seen(writer)).toBe(made.worktree);
		expect(await seen({ agentRole: "writer" })).toBe(vms.parentRepo);
		// A reader a worktree writer started looks at that writer's files.
		expect(await seen({ agentRole: "reviewer", agentFork: made })).toBe(
			made.worktree,
		);
		expect(await seen({ agentRole: "reviewer" })).toBe(vms.parentRepo);
		// Scoping again from a writer's machines starts from the plain ones.
		expect(
			await seen(
				{ agentRole: "reviewer" },
				machinesForAgentSession(vms.machines, session(writer)),
			),
		).toBe(vms.parentRepo);
	});
});

describe("room for another writer", () => {
	const room = (mib: number, writers: number, starting: number, disk = 9_000) =>
		sharedMachineRefusal({
			...parseSharedMachineProbe(
				`MemAvailable:   ${mib * 1024} kB\nDiskFree: ${disk * 1024}\n`,
			),
			writers,
			starting,
		});
	it("needs free disk too; a machine that does not say is not refused", async () => {
		expect(room(64_000, 0, 0, 400)).toBe("disk");
		expect(room(64_000, 0, 2, 1_000)).toBe("disk");
		expect(room(64_000, 0, 2, 2_900)).toBeNull();
		expect(parseSharedMachineProbe("")).toEqual({
			freeMib: null,
			freeDiskMib: null,
			oldFolders: [],
		});
		const vms = setup();
		const { stdout } = await vms.machines.exec(parentVm, SHARED_MACHINE_PROBE);
		expect(parseSharedMachineProbe(stdout).freeDiskMib).toBeGreaterThan(0);
	});
	it("needs free memory for each writer about to start, and stops at the cap", () => {
		expect(room(1_000, 6, 0)).toBeNull();
		expect(room(400, 0, 0)).toBe("memory");
		expect(room(1_000, 0, 1)).toBe("memory");
		expect(room(64_000, WORKTREE_WRITERS_PER_MACHINE, 0)).toBe("cap");
		expect(room(64_000, WORKTREE_WRITERS_PER_MACHINE - 1, 1)).toBe("cap");
	});
});
