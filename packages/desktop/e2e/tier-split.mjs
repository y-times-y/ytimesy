#!/usr/bin/env node
// Splits journey files into the gate and advisory sets by tiers.json.
//   node tier-split.mjs                   every journey
//   node tier-split.mjs <file> <file> ... only these (journey files)
// Prints GITHUB_OUTPUT lines: gate_files, gate_shards, advisory_files, advisory_shards
// (e2e.yml's plan job). A journey in neither tier is treated as gate: the
// guard test (tests/e2e-tiers.test.ts) is what makes someone place it.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export function loadTiers(path = join(here, "tiers.json")) {
	return JSON.parse(readFileSync(path, "utf8"));
}

export const journeyName = (file) =>
	file.replace(/^.*\//, "").replace(/\.e2e\.ts$/, "");

export function advisoryNames(tiers) {
	return new Set(tiers.advisory.journeys.map((a) => a.journey));
}

export function allJourneyFiles(dir = join(here, "journeys")) {
	return readdirSync(dir)
		.filter((f) => f.endsWith(".e2e.ts"))
		.sort()
		.map((f) => `packages/desktop/e2e/journeys/${f}`);
}

// About six journeys a shard keeps a job near five minutes.
export function shardsFor(count) {
	if (count === 0) return [];
	if (count <= 6) return [1];
	if (count <= 14) return [1, 2];
	if (count <= 28) return [1, 2, 3, 4];
	return [1, 2, 3, 4, 5, 6, 7, 8];
}

export function split(tiers, files) {
	const advisory = advisoryNames(tiers);
	const gate = files.filter((f) => !advisory.has(journeyName(f)));
	const adv = files.filter((f) => advisory.has(journeyName(f)));
	return {
		gate_files: gate.join(" "),
		gate_shards: JSON.stringify(shardsFor(gate.length)).replace(/,/g, ", "),
		advisory_files: adv.join(" "),
		advisory_shards: JSON.stringify(shardsFor(adv.length)).replace(/,/g, ", "),
	};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const given = process.argv.slice(2);
	const out = split(loadTiers(), given.length ? given : allJourneyFiles());
	for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
}
