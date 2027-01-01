import { expect, it } from "vitest";
import { secondsOf, splitByTime } from "../scripts/vitest-shards";

it("puts every file in exactly one shard and spreads the slow ones", () => {
	const files = ["a", "b", "c", "d", "e"];
	const shards = splitByTime(files, 2, { a: 10, b: 6, c: 5 });
	expect(shards.flat().sort()).toEqual(files);
	expect(shards).toEqual([
		["a", "d", "e"],
		["b", "c"],
	]);
});

it("splits the same way whatever order the files arrive in", () => {
	const seconds = { x: 3, y: 3 };
	expect(splitByTime(["y", "z", "x"], 2, seconds)).toEqual(
		splitByTime(["x", "y", "z"], 2, seconds),
	);
});

it("a new journey counts as a usual journey, not as a quick unit test", () => {
	// 56 of 152 journeys had no time here and counted half a second each: one
	// shard of a pull request took 367 s next to three of 134 to 204.
	const journey = (name: string) =>
		`packages/desktop/e2e/journeys/${name}.e2e.ts`;
	expect(secondsOf(journey("not-listed"))).toBeGreaterThan(20);
	expect(secondsOf("src/domain/not-listed.test.ts")).toBeLessThan(1);
	expect(secondsOf(journey("known"), { [journey("known")]: 400 })).toBe(400);
});
