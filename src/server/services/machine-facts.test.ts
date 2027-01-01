import { expect, it, vi } from "vitest";
import { readMachineFacts } from "./machine-facts";

const LARGE = { cpu: 4, memoryGiB: 16 };
const reading = (gib: number, cpus = 4) => ({
	stdout: `cpus ${cpus}\nmemory ${gib * 1024 ** 2} ${(gib - 1) * 1024 ** 2}\ndisk 16777216 4194304\n`,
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
	expect(await readMachineFacts(workspace(exec), LARGE, 0)).toMatchObject({
		memoryGiB: 16,
	});
	expect(exec).toHaveBeenCalledTimes(3);
});

// Live, 2026-12-31: "Now: 2 CPUs, 8 GB memory" on a machine that had four.
it("waits for the new processors too: they can show after the memory", async () => {
	const exec = vi
		.fn()
		.mockResolvedValueOnce(reading(16, 2))
		.mockResolvedValue(reading(16, 4));
	expect(await readMachineFacts(workspace(exec), LARGE, 0)).toMatchObject({
		cpus: 4,
		memoryGiB: 16,
	});
});

it("says nothing rather than the old size when the memory does not show", async () => {
	const exec = vi.fn(async () => reading(4));
	expect(await readMachineFacts(workspace(exec), LARGE, 0)).toBeNull();
});

it("looks once when nothing grew", async () => {
	const exec = vi.fn(async () => reading(4));
	expect(await readMachineFacts(workspace(exec))).toMatchObject({
		memoryGiB: 4,
	});
	expect(exec).toHaveBeenCalledTimes(1);
});
