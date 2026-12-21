import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	allJourneyFiles,
	journeyName,
	loadTiers,
	shardsFor,
	split,
} from "../packages/desktop/e2e/tier-split.mjs";

const tiers = loadTiers();
const onDisk: string[] = readdirSync("packages/desktop/e2e/journeys")
	.filter((f) => f.endsWith(".e2e.ts"))
	.map((f) => f.replace(".e2e.ts", ""));
const gate: string[] = tiers.gate.journeys;
const advisory: {
	journey: string;
	owner?: string;
	evidence?: string;
	reason?: string;
}[] = tiers.advisory.journeys;

describe("E2E tiers (packages/desktop/e2e/tiers.json)", () => {
	it("places every journey file in exactly one tier: a new journey must be added to gate or advisory", () => {
		const placed = [...gate, ...advisory.map((a) => a.journey)];
		expect(
			onDisk.filter((j) => !placed.includes(j)),
			"journeys in neither tier",
		).toEqual([]);
		expect(
			placed.filter((j) => !onDisk.includes(j)),
			"tier entries with no journey file",
		).toEqual([]);
		expect(
			placed.filter((j, i) => placed.indexOf(j) !== i),
			"journeys in both tiers or twice",
		).toEqual([]);
	});
	it("gives every advisory journey an owner, a reason and ledger evidence", () => {
		for (const a of advisory) {
			expect(a.owner?.trim(), `${a.journey}: owner`).toBeTruthy();
			expect(a.reason?.trim(), `${a.journey}: reason`).toBeTruthy();
			expect(a.evidence?.trim(), `${a.journey}: ledger evidence`).toBeTruthy();
		}
	});
	it("records the macOS rule in the file, with an owner and the way back to the gate", () => {
		expect(tiers.macos.tier).toBe("advisory");
		for (const k of ["owner", "reason", "evidence", "promote"])
			expect(tiers.macos[k]?.trim(), `macos.${k}`).toBeTruthy();
	});
	it("names only core journeys that exist (the plan job fails on a missing one)", () => {
		expect(allJourneyFiles().length).toBe(onDisk.length);
	});
});

describe("tier-split (the plan job's split)", () => {
	const f = (n: string) => `packages/desktop/e2e/journeys/${n}.e2e.ts`;
	it("sends advisory journeys to the advisory set and the rest to the gate", () => {
		const a = advisory[0].journey;
		const out = split(tiers, [f(a), f(gate[0])]);
		expect(out.advisory_files).toBe(f(a));
		expect(out.gate_files).toBe(f(gate[0]));
		expect(out.gate_shards).toBe("[1]");
	});
	it("treats a journey in neither tier as gate (the guard test above is what makes someone place it)", () => {
		expect(split(tiers, [f("brand-new-journey")]).gate_files).toBe(
			f("brand-new-journey"),
		);
		expect(journeyName(f("x"))).toBe("x");
	});
	it("runs every journey on a full run, none twice, with no empty set getting shards", () => {
		const out = split(tiers, allJourneyFiles());
		expect(
			`${out.gate_files} ${out.advisory_files}`.trim().split(" ").sort(),
		).toEqual([...allJourneyFiles()].sort());
		expect(shardsFor(0)).toEqual([]);
		expect(split(tiers, [f(gate[0])]).advisory_shards).toBe("[]");
		expect(out.gate_shards).toBe("[1, 2, 3, 4, 5, 6, 7, 8]");
	});
});
