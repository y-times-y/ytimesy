import { expect, it } from "vitest";
import { splitByTime } from "../scripts/vitest-shards";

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

it("counts a journey nobody has timed yet as an ordinary one, not as free", () => {
	const shards = splitByTime(["new.e2e.ts", "a", "b"], 2, { a: 30, b: 5 });
	expect(shards).toEqual([["new.e2e.ts"], ["a", "b"]]);
});
