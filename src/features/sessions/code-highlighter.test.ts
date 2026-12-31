import type { HighlightResult } from "@streamdown/code";
import { expect, it } from "vitest";
import { codeHighlighter, HighlightCache } from "./code-highlighter";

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

const result = (text: string): HighlightResult => ({
	tokens: [[{ content: text, offset: 0 }]],
});

it("keeps only the most recently used code within its budget of characters", () => {
	const cache = new HighlightCache(10);
	cache.set("aaaa", result("a"));
	cache.set("bbbb", result("b"));
	// Reading a result makes it the newest: the other one goes first.
	expect(cache.get("aaaa")).toBeDefined();
	cache.set("cccc", result("c"));
	expect(cache.get("bbbb")).toBeUndefined();
	expect(cache.get("aaaa")).toBeDefined();
	expect(cache.get("cccc")).toBeDefined();
	expect(cache.chars).toBe(8);
	// The newest result stays even when it alone is over the budget.
	cache.set("x".repeat(25), result("x"));
	expect(cache.size).toBe(1);
	expect(cache.chars).toBe(25);
});

it("does not keep every streamed snapshot of a long chat's code blocks", () => {
	// Streamdown asks for each streamed chunk of a code block: sixty replies
	// of forty chunks each once stayed in memory for the life of the page.
	const cache = new HighlightCache(50_000);
	for (let reply = 0; reply < 60; reply++) {
		const block = `export const value${reply} = 1;\n`.repeat(120);
		for (let chunk = 1; chunk <= 40; chunk++)
			cache.set(
				block.slice(0, Math.ceil((block.length * chunk) / 40)),
				result(""),
			);
	}
	expect(cache.chars).toBeLessThanOrEqual(50_000);
	expect(cache.size).toBeLessThan(60 * 40);
});

it("asks once for a text asked for twice before it is ready", async () => {
	const code = "const askedTwice = 1;";
	const options = {
		code,
		language: "ts" as const,
		themes: codeHighlighter.getThemes(),
	};
	const answers = await Promise.all(
		[0, 1].map(
			() =>
				new Promise<HighlightResult>((resolve) => {
					const ready = codeHighlighter.highlight(options, resolve);
					if (ready) resolve(ready);
				}),
		),
	);
	expect(answers[0]).toBe(answers[1]);
	expect(linesOf(answers[0].tokens)).toEqual([code]);
	expect(codeHighlighter.highlight(options)).toBe(answers[0]);
});

it("colours a language by its alias and leaves an unknown one plain", async () => {
	const ask = (language: string) =>
		new Promise<HighlightResult>((resolve) => {
			const ready = codeHighlighter.highlight(
				{
					code: "x = 1",
					language: language as "ts",
					themes: codeHighlighter.getThemes(),
				},
				resolve,
			);
			if (ready) resolve(ready);
		});
	expect(codeHighlighter.supportsLanguage("py" as "ts")).toBe(true);
	expect(linesOf((await ask("py")).tokens)).toEqual(["x = 1"]);
	expect(codeHighlighter.supportsLanguage("nope" as "ts")).toBe(false);
	expect(linesOf((await ask("nope")).tokens)).toEqual(["x = 1"]);
});
