import { describe, expect, it } from "vitest";
import { shownOutput } from "./shown-output";

const lines = (n: number, from = 0) =>
	Array.from({ length: n }, (_, index) => `line ${from + index}`).join("\n");

describe("the part of a command's output an opened row draws", () => {
	it("draws a short output whole", () => {
		expect(shownOutput("a\nb\n")).toEqual({ text: "a\nb\n", hiddenLines: 0 });
		expect(shownOutput(lines(400))).toEqual({ text: lines(400), hiddenLines: 0 });
		expect(shownOutput(`${lines(400)}\n`).hiddenLines).toBe(0);
	});

	it("draws the last lines of a long output, and says how many are not drawn", () => {
		const shown = shownOutput(lines(20_000));
		expect(shown.text).toBe(lines(400, 19_600));
		expect(shown.hiddenLines).toBe(19_600);
	});

	it("draws the first lines when asked (a diff's headers are at its start)", () => {
		const shown = shownOutput(lines(1_000), "start");
		expect(shown.text).toBe(lines(400));
		expect(shown.hiddenLines).toBe(600);
	});

	it("keeps a 1 MB output to about 64 KB, in whole lines", () => {
		const output = Array.from(
			{ length: 600 },
			(_, index) => `${index} ${"x".repeat(2_000)}`,
		).join("\n");
		const shown = shownOutput(output);
		expect(shown.text.length).toBeLessThanOrEqual(64 * 1024);
		expect(shown.text.startsWith(`${600 - shown.text.split("\n").length} `)).toBe(
			true,
		);
		expect(output.endsWith(shown.text)).toBe(true);
		expect(shown.hiddenLines).toBe(600 - shown.text.split("\n").length);
		const head = shownOutput(output, "start");
		expect(head.text.length).toBeLessThanOrEqual(64 * 1024);
		expect(output.startsWith(head.text)).toBe(true);
	});

	it("cuts a single line longer than the limit", () => {
		const shown = shownOutput("y".repeat(200_000));
		expect(shown.text.length).toBe(64 * 1024);
		expect(shown.hiddenLines).toBe(1);
	});
});
