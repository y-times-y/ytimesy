import { describe, expect, it } from "vitest";
import { exploreAllInterleavings } from "./bounded-explorer";
import { machineSwapModel } from "./workspace-swap-model";

/** VM-02 (docs/invariants/workspace-ownership.md): once binding is done, every binder works on the machine the chat names. */
describe("VM-02: one machine per chat", () => {
	it("holds for two replacers of an unstartable VM (compare-and-swap)", () => {
		const result = exploreAllInterleavings(
			machineSwapModel(["unstartable", "unstartable"]),
		);
		expect(result.complete).toBe(true);
		expect([...result.shortestViolation.keys()]).toEqual([]);
	});

	it("holds for two recoverers of a gone VM (same slug, same copy)", () => {
		const result = exploreAllInterleavings(machineSwapModel(["gone", "gone"]));
		expect([...result.shortestViolation.keys()]).toEqual([]);
	});

	it("counterexample: a blind recovery write after a won swap leaves the turn on an unnamed machine", () => {
		const result = exploreAllInterleavings(
			machineSwapModel(["unstartable", "gone"]),
		);
		expect(result.complete).toBe(true);
		expect(
			result.shortestViolation.get(
				"!binder-works-on-a-machine-the-chat-does-not-name",
			),
		).toEqual([
			"turn (unstartable) reads the chat's machine (vm-0)",
			"turn (unstartable) makes copy vm-0-gen2",
			"Desktop (gone) reads the chat's machine (vm-0)",
			"turn (unstartable) swaps vm-0 -> vm-0-gen2 (compare-and-swap wins)",
			"Desktop (gone) makes copy vm-0-copy",
			"Desktop (gone) saves vm-0-copy (blind write)",
		]);
	});
});
