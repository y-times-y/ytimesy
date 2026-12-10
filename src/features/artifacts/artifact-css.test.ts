import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./artifact.css", import.meta.url), "utf8");

// The chat's `.session-markdown ul, ol` rules (padding, markers, 13px/20px white text) are
// more specific than a bare class, so the card's lists must restate theirs (seen in the real
// app: timeline and checklist flush against the header and cut off, bullets in the legend).
describe("artifact lists inside the chat", () => {
	it("restates list style, padding and text for the card's own lists", () => {
		expect(css).toMatch(/\.artifact :is\(ol, ul\)\s*\{[^}]*list-style:\s*none/);
		expect(css).toMatch(
			/\.artifact :is\(ol, ul\)\.artifact-body\s*\{[^}]*padding:\s*8px 12px 12px/,
		);
		expect(css).toMatch(
			/\.artifact :is\(ol, ul\) li\s*\{[^}]*color:\s*inherit/,
		);
	});

	it("keeps a stat delta on one line", () => {
		expect(css).toMatch(
			/\.artifact-stats dd small\s*\{[^}]*white-space:\s*nowrap/,
		);
	});

	it("never draws a focus stripe on the html frame's edge", () => {
		expect(css).toMatch(
			/\.artifact-frame:focus-visible\s*\{[^}]*outline-offset:\s*-2px/,
		);
	});
});
