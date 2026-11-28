// Shared settings for the property tests in tests/properties.
//
// Every property runs with a fixed seed and a bounded number of runs, so a CI
// run is deterministic and fast. A counterexample prints its seed and path; to
// explore more widely locally, set PROPERTY_RUNS=2000 (and PROPERTY_SEED to
// vary the seed). A found counterexample belongs in the test as a fixed
// `examples` entry so it stays covered whatever the seed.
import type fc from "fast-check";

const seed = Number(process.env.PROPERTY_SEED ?? 20261128);
const runs = Number(process.env.PROPERTY_RUNS ?? 100);

/** Options for pure properties: `fc.assert(fc.property(...), propertyOptions())`. */
export function propertyOptions(
	overrides: fc.Parameters<unknown> = {},
): fc.Parameters<unknown> {
	return { seed, numRuns: runs, ...overrides };
}

/** Options for properties that open a database or run many steps per case. */
export function slowPropertyOptions(
	overrides: fc.Parameters<unknown> = {},
): fc.Parameters<unknown> {
	return {
		seed,
		numRuns: Math.min(runs, Number(process.env.PROPERTY_SLOW_RUNS ?? 25)),
		...overrides,
	};
}
