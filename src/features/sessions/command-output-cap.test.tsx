import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import { CommandOutput } from "./tool-detail-body";

const output = Array.from(
	{ length: 20_000 },
	(_, index) => `PASS src/case-${index}.test.ts`,
).join("\n");

it("draws a long command output's last lines, with the rest a click away", () => {
	const html = renderToString(
		<CommandOutput command="pnpm vitest run" output={output} />,
	);
	expect(html).toContain("Show 19,600 earlier lines");
	expect(html).toContain("case-19999.test");
	expect(html).not.toContain("case-19599.test");
	// A line is an element: a few hundred, not twenty thousand.
	expect(html.split("<span").length).toBeLessThan(1_000);
});

it("draws a short output whole, without the button", () => {
	const html = renderToString(
		<CommandOutput command="pnpm vitest run" output="PASS one\nPASS two" />,
	);
	expect(html).not.toContain("earlier lines");
	expect(html).toContain("PASS two");
});
