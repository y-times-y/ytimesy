import { existsSync, globSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Metro tries every `.ts` name before any `.tsx` one, so `box.ts` wins over
 * `box.ios.tsx` and an iPhone silently gets the file meant for the others.
 */
describe("files made for one platform", () => {
	it("are never hidden by a plain file with another ending", () => {
		const hidden = globSync("src/**/*.{ios,android,native}.tsx").filter(
			(file) => existsSync(file.replace(/\.(ios|android|native)\.tsx$/, ".ts")),
		);
		expect(hidden).toEqual([]);
	});
});
