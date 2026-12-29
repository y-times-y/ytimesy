import { execFile } from "node:child_process";
import os from "node:os";
import type { MemoryLoad } from "../../../../src/domain/low-memory.ts";

/**
 * This Mac's memory for the low-memory card. The system's own warning level is
 * asked first (a few ms); only while it warns are the parts read (`top`, about
 * a second: `ps` counts only what is in RAM, and of an idle agent on a full Mac
 * that is a tenth of what it holds). Null: not low, or not a Mac.
 */
export type RunFile = (file: string, args: string[]) => Promise<string>;

const runFile: RunFile = (file, args) =>
	new Promise((resolve, reject) => {
		execFile(
			file,
			args,
			{ timeout: 8_000, maxBuffer: 8 * 1024 * 1024 },
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		);
	});

const UNITS = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 } as const;

/** `top -stats pid,ppid,mem`: each process, its parent and what it holds. */
export function processesFromTop(output: string) {
	const all = new Map<number, { parent: number; bytes: number }>();
	for (const line of output.split("\n")) {
		const match = /^(\d+)\*?\s+(\d+)\s+(\d+)([BKMG])/.exec(line.trim());
		if (!match) continue;
		all.set(Number(match[1]), {
			parent: Number(match[2]),
			bytes: Number(match[3]) * UNITS[match[4] as keyof typeof UNITS],
		});
	}
	return all;
}

/** Memory in use as Activity Monitor counts it: apps, wired and compressed. */
export function usedFromVmStat(output: string): number {
	const page = Number(/page size of (\d+) bytes/.exec(output)?.[1] ?? 0);
	const pages = (name: string) =>
		Number(new RegExp(`${name}:\\s+(\\d+)`).exec(output)?.[1] ?? 0);
	return (
		page *
		(pages("Anonymous pages") -
			pages("Pages purgeable") +
			pages("Pages wired down") +
			pages("Pages occupied by compressor"))
	);
}

/** What the processes at `roots` and everything they started hold, each counted once. */
export function treeBytes(
	all: ReturnType<typeof processesFromTop>,
	roots: readonly number[],
): number {
	const children = new Map<number, number[]>();
	for (const [pid, { parent }] of all)
		children.set(parent, [...(children.get(parent) ?? []), pid]);
	const seen = new Set<number>();
	const waiting = [...roots];
	let bytes = 0;
	for (let pid = waiting.pop(); pid !== undefined; pid = waiting.pop()) {
		if (seen.has(pid)) continue;
		seen.add(pid);
		bytes += all.get(pid)?.bytes ?? 0;
		waiting.push(...(children.get(pid) ?? []));
	}
	return bytes;
}

/** macOS's own pressure level, by the card's names; null: not low, or not a Mac. */
export async function memoryLevel(
	run: RunFile = runFile,
	platform: NodeJS.Platform = process.platform,
): Promise<MemoryLoad["level"] | null> {
	if (platform !== "darwin") return null;
	const level = Number(
		await run("/usr/sbin/sysctl", [
			"-n",
			"kern.memorystatus_vm_pressure_level",
		]),
	);
	return level >= 4 ? "critical" : level >= 2 ? "warning" : null;
}

export async function readMemoryLoad(input: {
	readonly pids: {
		readonly running: readonly number[];
		readonly parked: readonly number[];
	};
	readonly platform?: NodeJS.Platform;
	readonly totalBytes?: number;
	readonly run?: RunFile;
}): Promise<MemoryLoad | null> {
	const run = input.run ?? runFile;
	try {
		const level = await memoryLevel(run, input.platform);
		if (!level) return null;
		const [top, vmStat] = await Promise.all([
			run("/usr/bin/top", ["-l", "1", "-stats", "pid,ppid,mem"]),
			run("/usr/bin/vm_stat", []),
		]);
		const all = processesFromTop(top);
		return {
			level,
			totalBytes: input.totalBytes ?? os.totalmem(),
			usedBytes: usedFromVmStat(vmStat),
			agents: {
				count: input.pids.running.length,
				bytes: treeBytes(all, input.pids.running),
			},
			servers: { bytes: treeBytes(all, input.pids.parked) },
		};
	} catch {
		// A reading that fails never stands between a person and their message.
		return null;
	}
}
