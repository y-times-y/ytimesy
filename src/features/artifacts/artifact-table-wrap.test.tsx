import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { artifactSvg, parseArtifact, wrapText } from "#/domain/artifact";
import { ArtifactBlock } from "./artifact-block";

const long =
	"About $0.06 per GiB-month, billed on the written volume, with snapshots kept for ninety days";
const header = "AWS EC2 (you already run this fleet today)";
const spec = (columns: string[], rows: (string | number)[][]) =>
	JSON.stringify({ type: "table", title: "Compare", columns, rows });
const render = (source: string) =>
	renderToStaticMarkup(
		<ArtifactBlock source={source} streaming={false} fallback={<pre />} />,
	);

describe("artifact table text", () => {
	it("keeps long cells and headers whole, with a label for the stacked layout", () => {
		const html = render(
			spec(["Item", header, "Price"], [["Storage", long, 12.5]]),
		);
		expect(html).toContain(long);
		expect(html).toContain(header);
		expect(html).toContain('data-label="Item"');
		expect(html).not.toContain("…");
		expect(html).toContain('data-number="true"');
	});

	it("draws twelve columns without dropping any", () => {
		const columns = Array.from({ length: 12 }, (_, i) => `Column ${i}`);
		const html = render(spec(columns, [columns.map((c) => `${c} value`)]));
		for (const c of columns) expect(html).toContain(`${c} value`);
	});

	it("does not cut cell text in the stylesheet", () => {
		const css = readFileSync(
			new URL("./artifact.css", import.meta.url),
			"utf8",
		);
		const rule = (selector: string) =>
			css.split("}").find((block) => block.trim().startsWith(selector)) ?? "";
		const cells = rule(".artifact-table th,");
		expect(cells).not.toMatch(/nowrap|ellipsis/);
		expect(css).toContain("@container (max-width: 440px)");
		expect(rule(".artifact-stats dt")).not.toMatch(/nowrap|ellipsis/);
		expect(rule(".artifact-title")).not.toMatch(/nowrap|ellipsis/);
	});

	it("keeps text up to the new limits instead of cutting it", () => {
		const cell = "word ".repeat(90).trim();
		const parsed = parseArtifact(spec([header], [[cell]]));
		expect(parsed.status).toBe("ready");
		if (parsed.status === "ready" && parsed.artifact.type === "table")
			expect(parsed.artifact.rows[0][0]).toBe(cell);
	});
});

describe("artifact image export", () => {
	it("wraps long words and lines", () => {
		expect(wrapText("aaaa bbbb cccc", 9)).toEqual(["aaaa bbbb", "cccc"]);
		expect(wrapText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
	});

	it("writes every word of a long table, timeline, checklist and stat label", () => {
		const parsed = parseArtifact(
			JSON.stringify({
				type: "dashboard",
				title:
					"Freestyle versus AWS comparison for the storage and compute plans",
				stats: [{ label: "A rather long statistic label here", value: 1 }],
				tabs: [
					{
						name: "T",
						type: "table",
						columns: [header, "N"],
						rows: [[long, 3]],
					},
					{ name: "L", type: "timeline", events: [{ label: long }] },
					{ name: "C", type: "checklist", items: [{ text: long }] },
				],
			}),
		);
		if (parsed.status !== "ready") throw new Error("not ready");
		const svg = artifactSvg(parsed.artifact);
		expect(svg).not.toContain("…");
		const words = (text: string) => text.split(" ");
		const flat = svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
		for (const w of [...words(long), ...words(header)])
			expect(flat).toContain(w.replace("$", "$"));
	});
});
