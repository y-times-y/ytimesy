import { describe, expect, it } from "vitest";
import { exploreAllInterleavings } from "./bounded-explorer";
import { boxLeaseModel } from "./turn-box-lease-model";

/**
 * TURN-01..05 (docs/invariants/turn-lifecycle.md): the box turn lease,
 * explored over every interleaving of two boxes (each may stall, hang a
 * renewal or return as a zombie), the user's Stop, the database clock and
 * the lease sweep. Green tests pin both the properties that hold and the
 * shortest counterexamples of the ones that do not.
 */
describe("box turn lease, as the code orders its statements today", () => {
	const result = exploreAllInterleavings(
		boxLeaseModel({ sweepInOneTransaction: false }),
	);

	it("explores the whole bounded state space", () => {
		expect(result.complete).toBe(true);
		expect(result.statesVisited).toBeGreaterThan(1000);
	});

	it("TURN-01 holds: no write by a superseded lease is ever accepted", () => {
		expect(result.shortestViolation.has("!write-by-superseded-lease")).toBe(
			false,
		);
	});

	it("TURN-02 holds: a late (hung) renewal never revives a lapsed lease", () => {
		expect(result.shortestViolation.has("!stale-lease-revived")).toBe(false);
	});

	it("TURN-03 holds: a turn settles at most once", () => {
		expect(result.shortestViolation.has("!settled-twice")).toBe(false);
	});

	it("TURN-04 counterexample: a turn with takeovers left is failed instead of requeued", () => {
		expect(result.shortestViolation.get("!recoverable-turn-failed")).toEqual([
			"box A claims the turn (lease 1)",
			"15 s pass with no renewal",
			"15 s pass with no renewal",
			"the sweep requeues stale box turns",
			"15 s pass with no renewal",
			"the sweep settles stopped stale turns",
			"the sweep fails stale running turns",
		]);
	});

	it("TURN-05 counterexample: a stopped turn whose box died is failed, not settled as stopped", () => {
		expect(result.shortestViolation.get("!stopped-turn-failed")).toEqual([
			"box A claims the turn (lease 1)",
			"15 s pass with no renewal",
			"15 s pass with no renewal",
			"the user presses Stop",
			"the sweep requeues stale box turns",
			"the sweep settles stopped stale turns",
			"15 s pass with no renewal",
			"the sweep fails stale running turns",
		]);
	});
});

describe("box turn lease, with the sweep's statements in one transaction (candidate fix)", () => {
	const result = exploreAllInterleavings(
		boxLeaseModel({ sweepInOneTransaction: true }),
	);

	it("has no counterexample to TURN-01..05", () => {
		expect(result.complete).toBe(true);
		expect([...result.shortestViolation.keys()]).toEqual([]);
	});
});
