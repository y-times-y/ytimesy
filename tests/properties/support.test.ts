import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { propertyOptions } from "./support";

describe("property test support", () => {
	it("is deterministic: the same seed generates the same values", () => {
		const draw = () => {
			const seen: number[] = [];
			fc.assert(
				fc.property(fc.integer(), (n) => {
					seen.push(n);
				}),
				propertyOptions(),
			);
			return seen;
		};
		expect(draw()).toEqual(draw());
	});
});
