import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = readFileSync(
	new URL("./project-sidebar.tsx", import.meta.url),
	"utf8",
);

it("puts an Open as project action on an imported folder's heading, only when it has no project", () => {
	expect(source).toContain("Open as project");
	// The action comes from the same rule the domain tests pin.
	expect(source).toMatch(/folderOpenAsProject\(project, folderProjects/);
	expect(source).toMatch(/openFolder && firstImported/);
});

it("lists imported threads under the project their folder became", () => {
	expect(source).toMatch(
		/importedRowsUnderProjects\(importedFeed, folderProjects/,
	);
	// Everything downstream reads the re-keyed rows, not the raw feed.
	expect(source.match(/importedFeed/g)?.length).toBe(3);
});
