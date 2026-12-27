import { describe, expect, it } from "vitest";
import {
	processesFromTop,
	readMemoryLoad,
	treeBytes,
	usedFromVmStat,
} from "./memory-load.ts";

const MB = 1024 ** 2;
const TOP = `Processes: 5 total
PID    PPID   MEM
100    1      80M
101    100    118M+
102    101    43M
200    1      1G
300*   1      512K
`;
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     3620.
Pages wired down:                             393122.
Pages purgeable:                                   2.
Anonymous pages:                              151667.
Pages occupied by compressor:                 359788.
`;

const answers =
	(level: string, asked: string[] = []) =>
	async (file: string) => {
		asked.push(file);
		if (file.endsWith("sysctl")) return `${level}\n`;
		return file.endsWith("top") ? TOP : VM_STAT;
	};
const pids = { running: [100], parked: [200] };

describe("this Mac's memory", () => {
	it("reads nothing more while the system does not warn", async () => {
		const asked: string[] = [];
		expect(
			await readMemoryLoad({
				pids,
				platform: "darwin",
				run: answers("1", asked),
			}),
		).toBeNull();
		expect(asked).toEqual(["/usr/sbin/sysctl"]);
	});

	it("counts agents and dev servers with what they started", async () => {
		expect(
			await readMemoryLoad({
				pids,
				platform: "darwin",
				totalBytes: 16 * 1024 * MB,
				run: answers("2"),
			}),
		).toEqual({
			level: "warning",
			totalBytes: 16 * 1024 * MB,
			usedBytes: (151667 - 2 + 393122 + 359788) * 16384,
			agents: { count: 1, bytes: 241 * MB },
			servers: { bytes: 1024 * MB },
		});
	});

	it("is silent when a reading fails, and off a Mac", async () => {
		const run = async () => {
			throw new Error("no");
		};
		expect(await readMemoryLoad({ pids, platform: "darwin", run })).toBeNull();
		expect(await readMemoryLoad({ pids, platform: "linux" })).toBeNull();
	});

	it("counts a process once, also under two roots", () => {
		const all = processesFromTop(TOP);
		expect(treeBytes(all, [100, 101])).toBe(241 * MB);
		expect(usedFromVmStat("")).toBe(0);
	});
});
