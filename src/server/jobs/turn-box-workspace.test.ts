import { describe, expect, it, vi } from "vitest";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { boxTurnWorkspace } from "./turn-box-workspace";

const owner = {
	id: "chat-1",
	userId: "user-1",
	providerRef: "vm-1",
} as AgentSessionRecord;

function machines(ensure: () => Promise<string>) {
	return {
		ensureRunning: vi.fn(ensure),
		readTextFile: vi.fn(async () => "/workspace/repo\n"),
	} as unknown as WorkspaceMachines & {
		ensureRunning: ReturnType<typeof vi.fn>;
	};
}

describe("a box turn's workspace", () => {
	// 2026-12-28: Stop was not heard until the machine had woken.
	it("stops waiting for a machine that is still waking when the turn is stopped", async () => {
		const box = machines(() => new Promise<string>(() => undefined));
		const stop = new AbortController();
		const turn = boxTurnWorkspace(box);
		turn.warm(owner);
		const prepared = turn.workspace(box, owner, stop.signal)();
		const reason = new Error("stopped");
		stop.abort(reason);
		await expect(prepared).rejects.toBe(reason);
		expect(box.ensureRunning).toHaveBeenCalledTimes(1);
	});

	it("measures the scoped checkout note read separately from vm/ensure", async () => {
		let time = 0;
		const box = machines(async () => {
			time += 100;
			return "vm-1";
		});
		vi.mocked(box.readTextFile).mockImplementationOnce(async () => {
			time += 25;
			return "/workspace/another-repo\n";
		});
		const now = vi.spyOn(performance, "now").mockImplementation(() => time);
		try {
			const report = vi.fn(() => {
				throw new Error("logger failure");
			});
			const turn = boxTurnWorkspace(box, report);
			const prepare = turn.workspace(box, owner, new AbortController().signal);
			await expect(prepare()).resolves.toMatchObject({
				cwd: "/workspace/another-repo",
			});
			await prepare.checkedOut();
			expect(box.readTextFile).toHaveBeenCalledTimes(1);
			expect(report.mock.calls).toEqual([
				[{ elapsedMs: 25, outcome: "ready" }],
			]);
		} finally {
			now.mockRestore();
		}
	});

	it("measures an invalid note without preventing the original failure", async () => {
		const box = machines(async () => "vm-1");
		vi.mocked(box.readTextFile).mockResolvedValueOnce("private relative path");
		const report = vi.fn(() => {
			throw new Error("logger failure");
		});
		const turn = boxTurnWorkspace(box, report);
		await expect(
			turn.workspace(box, owner, new AbortController().signal)(),
		).rejects.toThrow("Prepared repository path is unavailable.");
		expect(report.mock.calls).toEqual([
			[{ elapsedMs: expect.any(Number), outcome: "failed" }],
		]);
	});
	it("starts the edge's vm/ensure when warmed, and the workspace uses that one request", async () => {
		const box = machines(async () => "vm-1");
		const turn = boxTurnWorkspace(box);
		turn.warm(owner);
		expect(box.ensureRunning).toHaveBeenCalledTimes(1);
		const ready = await turn.workspace(
			box,
			owner,
			new AbortController().signal,
		)();
		expect(ready).toMatchObject({ vm: "vm-1", cwd: "/workspace/repo" });
		expect(box.ensureRunning).toHaveBeenCalledTimes(1);
	});

	it("asks again when the warm-up failed, so a blip does not fail the turn", async () => {
		const box = machines(async () => "vm-1");
		box.ensureRunning.mockRejectedValueOnce(new Error("edge blip"));
		const turn = boxTurnWorkspace(box);
		turn.warm(owner);
		const ready = await turn.workspace(
			box,
			owner,
			new AbortController().signal,
		)();
		expect(ready.vm).toBe("vm-1");
		expect(box.ensureRunning).toHaveBeenCalledTimes(2);
	});

	it("does not warm a chat without a machine (Y² has none; a new chat's is made by its workspace)", async () => {
		const box = machines(async () => "vm-new");
		const turn = boxTurnWorkspace(box);
		turn.warm({ ...owner, providerRef: null });
		expect(box.ensureRunning).not.toHaveBeenCalled();
	});

	it("uses a warm-up once: the next step asks the edge itself", async () => {
		const box = machines(async () => "vm-1");
		const turn = boxTurnWorkspace(box);
		turn.warm(owner);
		const signal = new AbortController().signal;
		await turn.workspace(box, owner, signal)();
		await turn.workspace(box, owner, signal)();
		expect(box.ensureRunning).toHaveBeenCalledTimes(2);
	});
});

describe("a new chat's plan on a box", () => {
	const newChat = {
		...owner,
		providerRef: null,
	} as unknown as AgentSessionRecord;
	const plan = {
		pinnedBase: "b".repeat(40),
		plannedDirectory: "/home/ubuntu/repo",
		hooksFile: { present: false as const },
	};
	function planning(answer: () => Promise<typeof plan | null>) {
		const box = machines(async () => "vm-1") as unknown as WorkspaceMachines & {
			plan: ReturnType<typeof vi.fn>;
		};
		box.plan = vi.fn(answer);
		return box;
	}

	it("reports the planned commit, directory and hook file before any VM exists", async () => {
		const box = planning(async () => plan);
		const prepare = boxTurnWorkspace(box).workspace(
			box,
			newChat,
			new AbortController().signal,
		);
		expect(await prepare.pinnedBase()).toBe(plan.pinnedBase);
		expect(await prepare.plannedDirectory()).toBe(plan.plannedDirectory);
		expect(
			await prepare.pinnedBaseFile(plan.pinnedBase, ".ytimesy/hooks.json"),
		).toEqual({
			present: false,
		});
		expect(box.ensureRunning).not.toHaveBeenCalled();
	});

	it("answers a hook file only for the planned commit", async () => {
		const box = planning(async () => plan);
		const prepare = boxTurnWorkspace(box).workspace(
			box,
			newChat,
			new AbortController().signal,
		);
		expect(
			await prepare.pinnedBaseFile("c".repeat(40), ".ytimesy/hooks.json"),
		).toBeNull();
	});

	it("never plans for a chat that already has a machine", async () => {
		const box = planning(async () => plan);
		const prepare = boxTurnWorkspace(box).workspace(
			box,
			owner,
			new AbortController().signal,
		);
		expect(await prepare.pinnedBase()).toBeNull();
		expect(await prepare.plannedDirectory()).toBeNull();
		expect(box.plan).not.toHaveBeenCalled();
	});

	it("waits for the workspace as before when the plan cannot be read", async () => {
		const box = planning(async () => {
			throw new Error("edge unavailable");
		});
		const prepare = boxTurnWorkspace(box).workspace(
			box,
			newChat,
			new AbortController().signal,
		);
		expect(await prepare.pinnedBase()).toBeNull();
		expect(await prepare.plannedDirectory()).toBeNull();
		expect(await prepare.pinnedBaseFile("x", ".ytimesy/hooks.json")).toBeNull();
	});
});
