import { describe, expect, it, vi } from "vitest";
import {
	ComputerWorkspaceUnreachable,
	withoutComputerWorkspaces,
} from "./computer-workspace";

describe("the cloud's machines and a computer's workspace", () => {
	const machines = () => ({
		destroy: vi.fn(async (_vm: string) => undefined),
		exec: vi.fn(async (_vm: string, _command: string) => ({
			exitCode: 0,
			stdout: "",
			stderr: "",
		})),
		label: "cloud",
	});

	it("never sends a computer's folder to the VM provider", async () => {
		const inner = machines();
		const guarded = withoutComputerWorkspaces(inner);
		// Deleting a computer's folder is the computer's own work: a no-op here.
		await expect(guarded.destroy("local-dir:/home/a/repo-1")).resolves.toBe(
			undefined,
		);
		await expect(
			guarded.exec("local-dir:/home/a/repo-1", "ls"),
		).rejects.toBeInstanceOf(ComputerWorkspaceUnreachable);
		expect(inner.destroy).not.toHaveBeenCalled();
		expect(inner.exec).not.toHaveBeenCalled();
	});

	it("passes every cloud VM through unchanged", async () => {
		const inner = machines();
		const guarded = withoutComputerWorkspaces(inner);
		await guarded.destroy("vm-1");
		await guarded.exec("vm-1", "ls");
		expect(inner.destroy).toHaveBeenCalledWith("vm-1");
		expect(inner.exec).toHaveBeenCalledWith("vm-1", "ls");
		expect(guarded.label).toBe("cloud");
	});
});
