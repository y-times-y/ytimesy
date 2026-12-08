import fs from "node:fs";
import { expect, it } from "vitest";

it("with imported sessions the sidebar's sections share one scroll area", () => {
	const css = fs.readFileSync("src/styles.css", "utf8");
	expect(css).toMatch(/\.sidebar-scroll \{[^}]*overflow-y: auto/);
	expect(css).toMatch(/\.sidebar-scroll \{[^}]*min-height: 0/);
	expect(css).toMatch(/\.sidebar-scroll-off \{\s*display: contents/);
	const jsx = fs.readFileSync(
		"src/features/workspace/project-sidebar.tsx",
		"utf8",
	);
	expect(jsx).toMatch(/"sidebar-scroll"/);
});
