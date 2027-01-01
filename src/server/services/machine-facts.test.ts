import { expect, it, vi } from "vitest";
import { readMachineFacts } from "./machine-facts";

const reading = (gib: number) => ({
	stdout: `cpus 4\nmemory ${gib * 1024 ** 2} ${(gib - 1) * 1024 ** 2}\ndisk 16777216 4194304\n`,
	stderr: "",
	exitCode: 0,
});
const workspace = (exec: () => Promise<unknown>) =>
	({ machines: { exec }, vm: "vm" }) as unknown as Parameters<
		typeof readMachineFacts
	>[0];

// Live, 2026-12-31: "4 GB → 16 GB", and under it "Now: 4 GB memory".
it("after a growth it waits until the machine shows the new memory", async () => {
	const exec = vi
		.fn()
		.mockResolvedValueOnce(reading(4))
		.mockResolvedValueOnce(reading(4))
		.mockResolvedValue(reading(16));
	expect(await readMachineFacts(workspace(exec), 16, 0)).toMatchObject({
		memoryGiB: 16,
	});
	expect(exec).toHaveBeenCalledTimes(3);
});

it("says nothing rather than the old size when the memory does not show", async () => {
	const exec = vi.fn(async () => reading(4));
	expect(await readMachineFacts(workspace(exec), 16, 0)).toBeNull();
});

it("looks once when nothing grew", async () => {
	const exec = vi.fn(async () => reading(4));
	expect(await readMachineFacts(workspace(exec))).toMatchObject({
		memoryGiB: 4,
	});
	expect(exec).toHaveBeenCalledTimes(1);
});
