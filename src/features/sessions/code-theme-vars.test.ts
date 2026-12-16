import { describe, expect, it } from "vitest";
import { codeColor, themedHighlight } from "./code-theme-vars";

describe("code colours through the theme tokens", () => {
	it("draws each role of the built-in code theme through its token, with the built-in colour as fallback", () => {
		expect(codeColor("#FF6F7D")).toBe("var(--app-code-keyword, #ff6f7d)");
		expect(codeColor("#b8e986")).toBe("var(--app-code-string, #b8e986)");
		expect(codeColor("#6b6660")).toBe("var(--app-code-comment, #6b6660)");
		expect(codeColor("#ffffff")).toBe("var(--app-code-text, #ffffff)");
		expect(codeColor("#123456")).toBe("#123456");
		expect(codeColor(undefined)).toBeUndefined();
	});

	it("maps a highlight result's colours and keeps its text", () => {
		const result = {
			tokens: [
				[
					{
						content: "const",
						offset: 0,
						color: "#FF6F7D",
						htmlStyle: { color: "#24292E", "--shiki-dark": "#FF6F7D" },
					},
				],
			],
			fg: "#f8f8f2",
			bg: "#24292e",
		};
		const themed = themedHighlight(result as never) as unknown as typeof result;
		expect(themed.tokens[0]?.[0]).toEqual({
			content: "const",
			offset: 0,
			color: "var(--app-code-keyword, #ff6f7d)",
			htmlStyle: {
				color: "#24292E",
				"--shiki-dark": "var(--app-code-keyword, #ff6f7d)",
			},
		});
		expect(result.tokens[0]?.[0]?.color).toBe("#FF6F7D");
	});
});
