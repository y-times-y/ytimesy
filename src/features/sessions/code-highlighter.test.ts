import type { HighlightResult } from "@streamdown/code";
import { expect, it } from "vitest";
import { codeHighlighter } from "./code-highlighter";

const linesOf = (tokens: HighlightResult["tokens"]) =>
	tokens.map((line) => line.map((token) => token.content).join(""));

function highlight(code: string): Promise<HighlightResult["tokens"]> {
	return new Promise((resolve) => {
		const ready = codeHighlighter.highlight(
			{ code, language: "ts", themes: codeHighlighter.getThemes() },
			(result) => resolve(result.tokens),
		);
		if (ready) resolve(ready.tokens);
	});
}

it("colours each text as itself, even two texts that only differ in the middle", async () => {
	// Same length, same first and last 100 characters: the library's own cache
	// key cannot tell these apart, and a diff's new side once showed the old text.
	const lines = (middle: string) =>
		[
			...Array.from({ length: 6 }, (_, i) => `const before${i} = ${i};`),
			`const ${middle} = 5;`,
			...Array.from({ length: 6 }, (_, i) => `const after${i} = ${i};`),
		].join("\n");
	const before = lines("targetOld");
	const after = lines("targetNew");
	expect(after.length).toBe(before.length);
	expect(linesOf(await highlight(before))).toEqual(before.split("\n"));
	expect(linesOf(await highlight(after))).toEqual(after.split("\n"));
	// Asked again, both still answer with their own text.
	expect(linesOf(await highlight(after))).toEqual(after.split("\n"));
	expect(linesOf(await highlight(before))).toEqual(before.split("\n"));
});

it("keeps Windows line endings coloured", async () => {
	const code = "const a = 1;\r\nconst b = 2;";
	expect(linesOf(await highlight(code))).toEqual([
		"const a = 1;",
		"const b = 2;",
	]);
});
