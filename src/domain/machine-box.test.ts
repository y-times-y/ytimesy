import { expect, it } from "vitest";
import { MACHINE_BOX_FACES, machineBoxView } from "./machine-box";
import { MACHINE_SIZES } from "./machine-size";

it("shows 1, 2, 4, then 8 boxes, each inside its drawing, also close up", () => {
	// The faces one can see of a block of that many boxes.
	expect(MACHINE_SIZES.map(({ id }) => MACHINE_BOX_FACES[id].length)).toEqual([
		3, 5, 8, 12,
	]);
	for (const { id } of MACHINE_SIZES) {
		const [from = 0, , width = 0] = machineBoxView(id, true)
			.split(" ")
			.map(Number);
		const at = MACHINE_BOX_FACES[id]
			.flatMap(({ points }) => points.split(/[ ,]/))
			.map(Number);
		expect(Math.min(...at)).toBeGreaterThanOrEqual(from);
		expect(Math.max(...at)).toBeLessThanOrEqual(from + width);
	}
});
