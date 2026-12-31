import { describe, expect, it } from "vitest";
import { applyApiProgress } from "./api-progress";
import { machineHourlyUsd } from "./machine-size-policy";
import {
	MACHINE_PROBE,
	machineFactsLine,
	machineInUse,
	OWN_MACHINE_GAIN,
	parseMachineProbe,
	withMachineFacts,
} from "./own-machine";

const progress = (output: unknown, failed = false) =>
	applyApiProgress([], "t1", {
		type: "tool-result",
		id: "c1",
		name: "change_machine",
		output,
		failed,
	});

describe("what the thread shows", () => {
	it("one short line when the machine grew", () => {
		expect(
			progress({ changed: true, fromGiB: 8, toGiB: 16, next: "Rerun it." }),
		).toEqual([
			{
				kind: "notice",
				id: "t1:c1",
				message: "Machine moved from 8 GB to 16 GB",
			},
		]);
	});
	it("names the subagent whose own machine grew", () => {
		expect(
			progress({ changed: true, fromGiB: 4, toGiB: 8, agent: "2", next: "" }),
		).toMatchObject([
			{ message: "Subagent 2's machine moved from 4 GB to 8 GB" },
		]);
	});
	it("no such line when nothing changed or the call failed", () => {
		for (const items of [
			progress({ changed: false, reason: "No." }),
			progress({ changed: true, fromGiB: 8, toGiB: 16 }, true),
		])
			expect(JSON.stringify(items)).not.toContain("Machine moved");
	});
});

it("the prices an agent reads are the ones the limits are counted in", () => {
	for (const size of ["small", "medium", "large"] as const)
		expect(OWN_MACHINE_GAIN).toContain(`$${machineHourlyUsd(size).toFixed(2)}`);
});

describe("what an agent is told about its machine", () => {
	const probe = "cpus 4\nmemory 8132456 5242880\ndisk 16337788 9437184\n";
	const facts = parseMachineProbe(probe);

	it("reads the size and what is in use from the machine itself", () => {
		expect(MACHINE_PROBE).toContain("/proc/meminfo");
		expect(facts).toEqual({
			cpus: 4,
			memoryGiB: 8,
			usedGiB: 2.8,
			diskGiB: 16,
			diskFreeGiB: 9,
		});
		expect(facts && machineInUse(facts)).toBe(
			"4 CPUs, 8 GB memory with 2.8 GB in use now, 16 GB disk with 9 GB free",
		);
		expect(parseMachineProbe("sh: awk: not found")).toBeNull();
	});

	it("is one short line that says who shares it, without numbers that keep moving", () => {
		if (!facts) throw new Error("no facts");
		const line = machineFactsLine(facts, "leads");
		expect(line).toContain("4 CPUs, 8 GB memory, 16 GB disk");
		expect(line).not.toContain("2.8");
		expect(line.length / 4).toBeLessThan(65);
		expect(machineFactsLine(facts, "shared")).toContain(
			"agent that started you",
		);
		expect(machineFactsLine(facts, "alone")).toContain("Only you");
	});

	it("is added once, again only when it changed, and never rewrites what came before", () => {
		const task = { role: "user" as const, content: "Fix it" };
		const small = machineFactsLine(
			{ ...facts, memoryGiB: 8 } as never,
			"alone",
		);
		const big = machineFactsLine({ ...facts, memoryGiB: 16 } as never, "alone");
		const first = withMachineFacts([task], small);
		expect(first).toEqual([{ role: "user", content: small }, task]);
		const answered = [
			...first,
			{ role: "assistant" as const, content: "Done" },
			task,
		];
		expect(withMachineFacts(answered, small)).toBe(answered);
		const grownNow = withMachineFacts(answered, big);
		expect(grownNow.slice(0, answered.length)).toEqual(answered);
		// Back at the old size, the old line far above no longer stands.
		expect(withMachineFacts(grownNow, small).at(-1)?.content).toBe(small);
		expect(withMachineFacts(answered, null)).toBe(answered);
	});
});
