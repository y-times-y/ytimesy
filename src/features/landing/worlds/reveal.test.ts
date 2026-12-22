import { expect, it } from "vitest";
import { type Reveal, revealPath } from "./reveal";

const kinds: Reveal[] = ["dots", "slashes", "sun", "pixels", "wave", "dither"];

it.each(kinds)(
	"%s starts with nothing and ends with the whole page",
	(kind) => {
		expect(revealPath(kind, 0, 1440, 1100)).toBe("");
		expect(revealPath(kind, 1, 1440, 1100)).toBe("M0 0h1440v1100h-1440Z");
	},
);

it.each(kinds)("%s stays small enough to redraw every frame", (kind) => {
	for (const t of [0.1, 0.5, 0.9]) {
		const path = revealPath(kind, t, 2560, 1400);
		expect(path).not.toContain("NaN");
		expect(path.length).toBeGreaterThan(0);
		expect(path.length).toBeLessThan(120_000);
	}
});
