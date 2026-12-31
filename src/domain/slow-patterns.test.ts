import { describe, expect, it } from "vitest";
import { canvasDocument } from "./canvas";
import { canvasOutline } from "./canvas-text";
import { draftEnvironmentRecipe } from "./local-import";
import { modPageDocument } from "./mod-frame";

/** Text that took these patterns seconds, twice as long for every repeat more. */
const REPEATS = 25;
const took = (work: () => unknown) => {
	const start = performance.now();
	work();
	return performance.now() - start;
};

describe("text an agent or a file can hold never stalls the server", () => {
	it("a table row of many empty cells", () => {
		const row = `<table><tr>${"<td></td>".repeat(REPEATS)}<td>end</td></tr></table>`;
		expect(took(() => canvasOutline(row))).toBeLessThan(500);
		expect(canvasOutline(row)).toBe("| end");
	});

	it("many comments before a page that has no doctype", () => {
		const page = `<!--${"--><!--".repeat(REPEATS)}`;
		expect(took(() => canvasDocument(page))).toBeLessThan(500);
		expect(took(() => modPageDocument(page, {}))).toBeLessThan(500);
	});

	it("a command with many dashes", () => {
		const command = `yarn${" ---".repeat(REPEATS)} !`;
		expect(took(() => draftEnvironmentRecipe([command]))).toBeLessThan(500);
	});
});

describe("a leading doctype stays first", () => {
	it("also after comments and blank lines", () => {
		const start = "\n<!-- one --> <!-- two\n-->\n<!DOCTYPE html>";
		expect(canvasDocument(`${start}<p>x</p>`).startsWith(`${start}<meta`)).toBe(
			true,
		);
		expect(modPageDocument(`${start}<p>x</p>`, {}).startsWith(start)).toBe(
			true,
		);
	});

	it("is not looked for inside a comment or after other content", () => {
		for (const page of [
			"<!-- <!doctype html> --><p>x</p>",
			"<p>x</p><!doctype html>",
			"<!-- never closed <!doctype html>",
		])
			expect(canvasDocument(page).startsWith("<meta")).toBe(true);
	});
});
