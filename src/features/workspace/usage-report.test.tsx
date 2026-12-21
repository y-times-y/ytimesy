import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { withLocalUsage } from "#/domain/usage-report";
import { UsageReportView } from "./usage-report";

const row = (over: object) => ({
	day: "2026-11-24",
	provider: "anthropic",
	modelId: "claude-sonnet-5-5",
	projectId: "p",
	projectName: "acme/app",
	source: "box",
	turns: 2,
	unknownTurns: 0,
	inputTokens: 1000,
	outputTokens: 200,
	cacheReadTokens: 300,
	...over,
});
const rows = [
	row({}),
	row({ provider: "openai", modelId: "gpt-5.5", inputTokens: 5000, turns: 3 }),
	row({ day: "2026-11-20", unknownTurns: 1 }),
] as never;
const html = renderToStaticMarkup(
	<UsageReportView rows={rows} today="2026-11-25" />,
);

describe("UsageReportView", () => {
	it("shows totals, the range switch and every breakdown, with no stray text", () => {
		expect(html).toContain("tokens spent");
		expect(html).toMatch(/aria-pressed="true"[^>]*>30 days/);
		for (const name of ["By provider", "By model", "By project"])
			expect(html).toContain(`aria-label="${name}"`);
		expect(html).not.toMatch(/biome|would add/);
		expect(html).toContain("no token counts");
		expect(html).toContain("on your computer");
		expect(html).not.toContain("By where it ran");
		expect(html).toContain("Days are UTC");
	});

	it("labels every day cell with its date, split and turns, and gives the grid one tab stop", () => {
		expect(html.match(/role="gridcell"/g)?.length).toBeGreaterThan(360);
		expect(html.match(/tabindex="0"/g)).toHaveLength(1);
		const label =
			html.match(/aria-label="([^"]*Nov 24, 2026[^"]*)"/)?.[1] ?? "";
		expect(label).toMatch(/OpenAI \/ Codex 5\.2K/);
		expect(label).toMatch(/Anthropic 1\.2K/);
		expect(label).toContain("5 turns");
		expect(html).toMatch(/aria-label="[^"]*Nov 1, 2026: no usage"/);
	});

	it("colours each day by its dominant provider, with one step legend", () => {
		expect(html).toMatch(/data-level="4" data-provider="openai"/);
		expect(html).toContain("steps at");
		expect(html.match(/usage-heatmap-swatch/g)).toHaveLength(5);
	});

	it("says in a browser that chats kept only on a computer are counted in the app", () => {
		const browser = renderToStaticMarkup(
			<UsageReportView
				rows={rows}
				today="2026-11-25"
				computerCounted={false}
			/>,
		);
		expect(browser).toContain(
			"Chats kept only on this computer are counted in the desktop app.",
		);
		expect(browser).not.toContain("on your computer");
	});

	it("adds the computer's own chats to the headline totals, with no split", () => {
		const merged = renderToStaticMarkup(
			<UsageReportView
				rows={withLocalUsage(rows, [
					{
						day: "2026-11-24",
						modelId: "local/codex/gpt-5.5",
						turns: 4,
						unknownTurns: 0,
						inputTokens: 10000,
						outputTokens: 0,
						cacheReadTokens: 0,
					},
				])}
				today="2026-11-25"
			/>,
		);
		// 1.2K + 5.2K + 1.2K (cloud) + 10K (computer) = 17.6K, in one number.
		expect(merged).toMatch(/<strong>17\.6K<\/strong><span>tokens spent/);
		expect(merged).toContain("This computer");
		expect(merged).not.toContain("By where it ran");
	});
});
