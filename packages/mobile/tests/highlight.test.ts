import { describe, expect, it } from "vitest";
import { highlight } from "@/lib/highlight";

const tones = (text: string, language: string) =>
	Object.fromEntries(highlight(text, language).map((part) => [part.text.trim(), part.tone]));

describe("highlight", () => {
	it("never changes the text", () => {
		for (const text of ["const a = 'it\\'s' // ok\n", 'unclosed "string\nnext', "`a\nb`", "/* open", "#fff 3px"])
			for (const language of ["ts", "py", "css", "sql", "text"])
				expect(highlight(text, language).map((part) => part.text).join("")).toBe(text);
	});
	it("tells keywords, calls, strings, numbers and comments apart", () => {
		expect(tones('await run("x", 42) // go', "ts")).toMatchObject({ await: "keyword", run: "call", '"x"': "string", "42": "number", "// go": "comment" });
	});
	it("reads # as a comment only where it is one", () => {
		expect(tones("# note", "py")).toEqual({ "# note": "comment" });
		expect(tones("color: #abc", "css")).not.toHaveProperty("#abc", "comment");
	});
	it("leaves output alone", () => {
		expect(highlight("return for if", "output")).toEqual([{ text: "return for if", tone: "plain" }]);
	});
});
