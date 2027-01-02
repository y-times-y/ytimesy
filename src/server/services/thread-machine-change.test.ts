import { expect, it, vi } from "vitest";
import {
	changeThreadMachine,
	giveFirstMachineItsSize,
} from "./thread-machine-change";

const thread = { userId: "u", id: "t1", providerRef: "vm-1" };
const cloud = async () => ({ place: "cloud" });
const machines = (answer: unknown) => {
	const growMachine = vi.fn(async () => answer);
	return { growMachine, of: () => ({ growMachine }) as never };
};

it("grows the machine a thread has, and saves the size it then has", async () => {
	const m = machines({ kind: "grown", memoryGiB: 16 });
	const save = vi.fn(async () => true);
	expect(await changeThreadMachine(m.of, thread, "large", save, cloud)).toEqual(
		{
			kind: "grown",
			memoryGiB: 16,
		},
	);
	expect(m.growMachine).toHaveBeenCalledWith("vm-1", "large", "u");
	expect(save).toHaveBeenCalledWith("u", "t1", "large");
});
it("saves nothing when the machine kept its size", async () => {
	const save = vi.fn(async () => true);
	for (const kept of [
		{ kind: "cannot-shrink", memoryGiB: 16 },
		{ kind: "refused", reason: "a limit" },
		{ kind: "unconfirmed" },
	])
		expect(
			await changeThreadMachine(
				machines(kept).of,
				thread,
				"small",
				save,
				cloud,
			),
		).toEqual(kept);
	expect(save).not.toHaveBeenCalled();
});
it("a thread with no machine yet gets its first one at the size", async () => {
	const m = machines(null);
	const save = vi.fn(async () => true);
	expect(
		await changeThreadMachine(
			m.of,
			{ ...thread, providerRef: null },
			"large",
			save,
			cloud,
		),
	).toEqual({ kind: "first-start" });
	expect(m.growMachine).not.toHaveBeenCalled();
});
it("an overflow machine's size is fixed", async () => {
	const m = machines(null);
	expect(
		await changeThreadMachine(
			m.of,
			{ ...thread, machineProvider: "ec2" },
			"large",
			vi.fn(),
			cloud,
		),
	).toEqual({ kind: "fixed-size" });
	expect(m.growMachine).not.toHaveBeenCalled();
});
it("a thread on a computer has no cloud machine to change", async () => {
	const save = vi.fn(async () => true);
	expect(
		await changeThreadMachine(
			machines(null).of,
			{ ...thread, providerRef: null },
			"large",
			save,
			async () => ({ place: "device" }),
		),
	).toEqual({ kind: "on-computer" });
	expect(save).not.toHaveBeenCalled();
});
it("promises nothing while the first machine is being made", async () => {
	const save = vi.fn(async () => true);
	expect(
		await changeThreadMachine(
			machines(null).of,
			{ ...thread, providerRef: null, turnStatus: "running" },
			"large",
			save,
			cloud,
		),
	).toMatchObject({ kind: "refused" });
	expect(save).not.toHaveBeenCalled();
});

it("a machine copied before the first message gets the size picked with it", async () => {
	const first = { userId: "u", id: "t1", providerRef: "vm-1" };
	const save = vi.fn(async () => true);
	const grown = machines({ kind: "grown", fromGiB: 8, memoryGiB: 16 });
	await giveFirstMachineItsSize(grown.of(), { ...first, size: "large" }, save);
	expect(grown.growMachine).toHaveBeenCalledWith("vm-1", "large", "u");
	expect(save).not.toHaveBeenCalled();
	// Picked smaller than the copy: the thread takes the project's size again.
	const larger = machines({ kind: "cannot-shrink", memoryGiB: 8 });
	await giveFirstMachineItsSize(larger.of(), { ...first, size: "small" }, save);
	expect(save).toHaveBeenCalledWith("u", "t1", null);
});
it("a first machine that will not grow never fails the turn", async () => {
	const growMachine = vi.fn(async () => {
		throw new Error("down");
	});
	await expect(
		giveFirstMachineItsSize({ growMachine } as never, {
			userId: "u",
			id: "t1",
			providerRef: "vm-1",
			size: "large",
		}),
	).resolves.toBeUndefined();
});
