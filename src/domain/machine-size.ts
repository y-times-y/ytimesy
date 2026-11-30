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

/** "Large · 4 vCPU · 16 GiB RAM · 32 GiB disk": a machine size in words, for a hover card. */
export function machineSpecText(id?: MachineSizeId | null) {
	const size = machineSize(id ?? DEFAULT_MACHINE_SIZE);
	return `${size.name} · ${size.cpu} vCPU · ${size.memory / 1024} GiB RAM · ${size.storage / 1024} GiB disk`;
}
