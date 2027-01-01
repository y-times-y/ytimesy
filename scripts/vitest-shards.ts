import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** Seconds the slow test files take on CI; refresh from a run's reports when shards drift apart. */
const SLOW = JSON.parse(
	readFileSync(new URL("../tests/slow-files.json", import.meta.url), "utf8"),
) as Record<string, number>;

/** A test file not listed above. */
const QUICK = 0.5;
/** A journey not listed above: what most take (packages/desktop/e2e/journeys). */
const USUAL_JOURNEY = 39;

/** About how long a test file takes. */
export function secondsOf(
	file: string,
	seconds: Record<string, number> = SLOW,
): number {
	return seconds[file] ?? (file.endsWith(".e2e.ts") ? USUAL_JOURNEY : QUICK);
}

/**
 * Splits files so the shards take about the same time: slowest first, each onto
 * the lightest shard. Every shard computes the same split from the same list.
 */
export function splitByTime(
	files: readonly string[],
	count: number,
	seconds: Record<string, number> = SLOW,
): string[][] {
	const shards = Array.from({ length: count }, () => ({
		files: [] as string[],
		load: 0,
	}));
	const weight = (file: string) => secondsOf(file, seconds);
	for (const file of [...files].sort(
		(a, b) => weight(b) - weight(a) || (a < b ? -1 : 1),
	)) {
		const lightest = shards.reduce((a, b) => (b.load < a.load ? b : a));
		lightest.files.push(file);
		lightest.load += weight(file);
	}
	return shards.map((shard) => shard.files);
}

export class BalancedSequencer extends BaseSequencer {
	async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
		const { shard, root } = this.ctx.config;
		if (!shard) return specs;
		const name = (spec: TestSpecification) =>
			relative(root, spec.moduleId).replaceAll("\\", "/");
		const mine = new Set(
			splitByTime(specs.map(name), shard.count)[shard.index - 1],
		);
		return specs.filter((spec) => mine.has(name(spec)));
	}
}
