import { z } from "zod";
import { PLATFORM_LIMITS } from "./platform-limits";

export const machineSizeId = z.enum([
	"small",
	"medium",
	"large",
	"extra-large",
]);
export type MachineSizeId = z.infer<typeof machineSizeId>;
/** Measured sufficient for ordinary work on a 541k-line repo (docs/workspace-retention.md): heavy steps raise it, small is for research. */
export const DEFAULT_MACHINE_SIZE: MachineSizeId = "medium";

export const MACHINE_SIZES = [
	{
		id: "small",
		name: "Small",
		cpu: 2,
		memory: 4096,
		storage: 16384,
		description: "Lightweight projects and focused edits",
	},
	{
		id: "medium",
		name: "Medium",
		cpu: 4,
		memory: 8192,
		storage: PLATFORM_LIMITS.defaultDiskMib,
		description: "Everyday development and testing",
	},
	{
		id: "large",
		name: "Large",
		cpu: 4,
		memory: 16384,
		storage: PLATFORM_LIMITS.defaultDiskMib,
		description: "Apps, browsers and parallel tests",
	},
	{
		id: "extra-large",
		name: "Ultra",
		cpu: 8,
		memory: 16384,
		storage: 65536,
		description: "Large builds and demanding toolchains",
	},
] as const;

export function machineSize(id: MachineSizeId = DEFAULT_MACHINE_SIZE) {
	const size = MACHINE_SIZES.find((size) => size.id === id);
	if (!size) throw new Error("Machine size is not available.");
	return size;
}

/** Snapshot copies cannot shrink; charge and provision the effective shape, not the label. */
export function effectiveMachineResources(
	current: { cpu: number; memory: number; storage: number },
	requested: { cpu: number; memory: number; storage: number },
) {
	return {
		cpu: Math.max(current.cpu, requested.cpu),
		memory: Math.max(current.memory, requested.memory),
		storage: Math.max(current.storage, requested.storage),
	};
}

/** What asking for another size did to a thread's machine. */
export type MachineChange =
	/** No machine yet: its first one is made at this size. */
	| { readonly kind: "first-start" }
	/** It has the size now, files and processes kept. */
	| {
			readonly kind: "grown";
			readonly fromGiB: number;
			readonly memoryGiB: number;
	  }
	| { readonly kind: "same"; readonly memoryGiB: number }
	/** A machine only grows: it keeps what it has. */
	| { readonly kind: "cannot-shrink"; readonly memoryGiB: number }
	/** An overflow machine keeps the size it was made with. */
	| { readonly kind: "fixed-size" }
	/** The thread works on a person's computer. */
	| { readonly kind: "on-computer" }
	| { readonly kind: "refused"; readonly reason: string }
	/** No clear answer: the larger size may still land. */
	| { readonly kind: "unconfirmed" };

/** The change in one sentence for the Super agent: what the machine is now, never what was hoped. */
export function machineChangeText(size: MachineSizeId, change: MachineChange) {
	switch (change.kind) {
		case "first-start":
			return `Its machine will be ${size} from its first start.`;
		case "grown":
			return `Its machine now has ${change.memoryGiB} GiB of memory (files kept).`;
		case "same":
			return `Its machine already had ${change.memoryGiB} GiB of memory.`;
		case "cannot-shrink":
			return `Its machine was not changed: a machine cannot shrink, it keeps ${change.memoryGiB} GiB of memory.`;
		case "fixed-size":
			return "Its machine was not changed: it is an overflow machine, whose size is fixed. Start a new thread for a larger one.";
		case "on-computer":
			return "No machine was changed: this thread works on a computer, not in the cloud.";
		case "refused":
			return `Its machine was not changed: ${change.reason}. The thread works on at its old size.`;
		case "unconfirmed":
			return `It is not confirmed that its machine is ${size} now; it may still have its old size.`;
	}
}

/** "Large · 4 vCPU · 16 GiB RAM · 32 GiB disk": a machine size in words, for a hover card. */
export function machineSpecText(id?: MachineSizeId | null) {
	const size = machineSize(id ?? DEFAULT_MACHINE_SIZE);
	return `${size.name} · ${size.cpu} vCPU · ${size.memory / 1024} GiB RAM · ${size.storage / 1024} GiB disk`;
}

/** "4 CPUs · 8 GB", beside a size's name where a person picks one. */
export function machineSpecShort(id: MachineSizeId) {
	const size = machineSize(id);
	return `${size.cpu} CPUs · ${size.memory / 1024} GB`;
}

/** A machine that exists only grows: a size with less of anything cannot be picked for it. */
export function machineFits(
	size: MachineSizeId,
	has: MachineSizeId | null,
): boolean {
	if (!has) return true;
	const [next, now] = [machineSize(size), machineSize(has)];
	return next.cpu >= now.cpu && next.memory >= now.memory;
}

/** Why the size a person picked for their thread is not its machine's; null when it is. */
export function machineChangeProblem(change: MachineChange): string | null {
	switch (change.kind) {
		case "first-start":
		case "grown":
		case "same":
			return null;
		case "cannot-shrink":
			return "A thread's machine can only get bigger.";
		case "fixed-size":
			return "This thread's machine has a fixed size. Start a new thread for another one.";
		case "on-computer":
			return "This thread runs on a computer.";
		case "refused":
			return `The machine was not changed: ${change.reason}.`;
		case "unconfirmed":
			return "The machine may not have changed. Try again in a minute.";
	}
}
