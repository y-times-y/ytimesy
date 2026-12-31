import { expect, test } from "vitest";
import { newTypeErrors, planFor, typeErrors } from "../scripts/type-ratchet";

const read = (output: string) => typeErrors(output, "tsconfig.json");

test("code that moved is the same error", () => {
	const before = read("src/a.ts(3,1): error TS2304: Cannot find name 'x'.");
	const after = read("src/a.ts(90,7): error TS2304: Cannot find name 'x'.");
	const known = before.map(({ key }) => key);
	expect(newTypeErrors(after, known)).toEqual({ fresh: [], fixed: [] });
});

test("a second one in the same file is new", () => {
	const line = "src/a.ts(3,1): error TS2304: Cannot find name 'x'.";
	const again = "src/a.ts(9,1): error TS2304: Cannot find name 'x'.";
	const known = read(line).map(({ key }) => key);
	const { fresh } = newTypeErrors(read(`${line}\n${again}`), known);
	expect(fresh.map(({ at }) => at)).toEqual(["src/a.ts:9"]);
});

test("a fixed error is named, so it leaves the list", () => {
	expect(newTypeErrors([], ["tsconfig.json src/a.ts TS1: x"]).fixed).toEqual([
		"tsconfig.json src/a.ts TS1: x",
	]);
});

test("a project that cannot be read is an error too", () => {
	expect(read("error TS5083: Cannot read file 'tsconfig.json'.")).toHaveLength(
		1,
	);
});

test("does not start on a machine whose memory it would fill, and takes turns on a small one", () => {
	expect(planFor(3_915)).toBe("refuse");
	expect(planFor(8_011)).toBe("in-turn");
	expect(planFor(16_000)).toBe("at-once");
});
