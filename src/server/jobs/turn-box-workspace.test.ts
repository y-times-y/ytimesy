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
