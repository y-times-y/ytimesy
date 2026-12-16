import { describe, expect, it } from "vitest";
import { sanitizeThemeCss } from "./theme-css";

const FONT = "data:font/woff2;base64,d09GMgABAAAAA";

describe("theme CSS keeps the sandbox: nothing reaches the network", () => {
	it("keeps ordinary rules and embedded fonts as they are", () => {
		const css = `:root { --app-canvas: #f7f6f3; }\n@font-face { font-family: "Calm"; src: url(${FONT}) format("woff2"); }\n@font-face { font-family: "Q"; src: url("${FONT}"); }`;
		expect(sanitizeThemeCss(css)).toBe(css);
	});

	it("drops @import in every spelling", () => {
		for (const rule of [
			'@import url("https://fonts.example.com/a.css");',
			"@import 'https://x.example/b.css' screen;",
			"@IMPORT url(https://x.example/c.css);",
		]) {
			const out = sanitizeThemeCss(`${rule}\n:root{--app-ink:#111}`);
			expect(out, rule).not.toMatch(/@import/i);
			expect(out, rule).not.toContain("example");
			expect(out).toContain("--app-ink:#111");
		}
	});

	it("replaces every url() that is not data: with none", () => {
		const out = sanitizeThemeCss(
			`a{background:url(https://t.example/p.png)} b{background:url( "//t.example/q.png" )} c{background:url('/r.png')} d{src:url(${FONT})}`,
		);
		expect(out).not.toContain("example");
		expect(out).not.toContain("/r.png");
		expect(out.match(/url\(/g)?.length).toBe(1);
		expect(out).toContain("background:none");
	});

	it("sees through CSS escapes and comments", () => {
		for (const css of [
			"a{background:\\75 rl(https://t.example/1.png)}",
			"a{background:u\\72l(https://t.example/2.png)}",
			"@\\69mport 'https://t.example/3.css';",
			"a{background:url/**/(https://t.example/4.png)}",
		])
			expect(sanitizeThemeCss(css), css).not.toContain("example");
	});

	it("drops image-set() and src() with addresses", () => {
		const out = sanitizeThemeCss(
			`a{background:image-set("https://t.example/1.png" 1x)} b{background:-webkit-image-set("https://t.example/2.png" 1x)} c{src:src("https://t.example/3.woff2")}`,
		);
		expect(out).not.toContain("example");
	});
});
