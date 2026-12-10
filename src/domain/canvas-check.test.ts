import { describe, expect, it } from "vitest";
import { canvasConfirmation } from "./canvas";
import { canvasProblems } from "./canvas-check";

const PAGE = (body: string) =>
	`<!doctype html><html><body>${body}</body></html>`;

describe("canvasProblems (the tool's static self-check)", () => {
	it("finds nothing in a clean page, with inline SVG, data URIs and a kit chart", () => {
		expect(
			canvasProblems(
				PAGE(
					`<img src="data:image/png;base64,AAAA"><svg viewBox="0 0 1 1"></svg><div data-yt-chart='{"type":"bar","series":[{"name":"a","y":[1,2]}]}'></div><script>var a = 1;</script>`,
				),
			),
		).toEqual([]);
	});

	it("says when the document is not HTML or is fenced", () => {
		expect(canvasProblems("just words")[0]).toMatch(/no HTML tags/);
		expect(canvasProblems("```html\n<p>x</p>\n```")[0]).toMatch(/code fence/);
	});

	it("finds a script that does not parse, and one that does", () => {
		expect(canvasProblems(PAGE("<script>var = ;</script>")).join(" ")).toMatch(
			/Script 1 has a syntax error/,
		);
		expect(
			canvasProblems(PAGE("<script>const x = [1,2].map(n => n*2)</script>")),
		).toEqual([]);
		// A module or JSON script is not parsed as a classic script.
		expect(
			canvasProblems(PAGE(`<script type="application/json">{"a":</script>`)),
		).toEqual([]);
	});

	it("finds remote and relative loads the offline policy would block", () => {
		const found = canvasProblems(
			PAGE(
				`<script src="https://cdn.example.com/x.js"></script><img src="logo.png"><link rel="stylesheet" href="//fonts.example.com/a.css"><style>@import url("https://x.test/a.css"); .a{background:url(https://x.test/i.png)}</style>`,
			),
		).join("\n");
		expect(found).toContain("cdn.example.com");
		expect(found).toContain("logo.png");
		expect(found).toContain("fonts.example.com");
		expect(found).toContain("@import");
		expect(found).toContain("CSS url()");
	});

	it("finds network calls and open markup", () => {
		const found = canvasProblems(
			PAGE(`<table><tr><td>1</td></tr><script>fetch('/x')</script>`),
		).join("\n");
		expect(found).toContain("network requests");
		expect(found).toContain("<table> is never closed");
	});

	it("finds chart data the kit cannot read", () => {
		expect(
			canvasProblems(PAGE(`<div data-yt-chart='{"type":"bar"}'></div>`)).join(),
		).toContain("needs");
		expect(
			canvasProblems(PAGE(`<div data-yt-chart='not json'></div>`)).join(),
		).toContain("not valid JSON");
	});

	it("reports at most six problems", () => {
		const many = Array.from(
			{ length: 12 },
			(_, i) => `<img src="https://x.test/${i}.png">`,
		).join("");
		expect(canvasProblems(PAGE(many)).length).toBe(6);
	});

	it("reaches the model in the confirmation, with the instruction to fix and show again", () => {
		const text = canvasConfirmation({
			title: "T",
			revision: 1,
			html: "<p>x</p>",
			problems: ["Script 1 has a syntax error: x."],
		});
		expect(text).toContain("Self-check found a problem");
		expect(text).toContain("again with the same title");
		expect(
			canvasConfirmation({ title: "T", revision: 1, html: "<p>x</p>" }),
		).not.toContain("Self-check");
	});
});
