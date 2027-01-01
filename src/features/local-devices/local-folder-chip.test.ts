import { describe, expect, it } from "vitest";
import { folderLabelFor, folderRows } from "./local-folder-chip";

describe("the folder shown on the new chat's chip", () => {
	const folders = [
		{ name: "shop-app", path: "/Users/ada/shop-app" },
		// A local-only computer's folder from the browser: an opaque id stands where a path would.
		{ name: "web-proof-app", path: "folder:c85a30acc3bf477801d83e17" },
	];
	it("is the name the computer gave, for an opaque id as for a path", () => {
		expect(folderLabelFor(folders, "folder:c85a30acc3bf477801d83e17")).toBe(
			"web-proof-app",
		);
		expect(folderLabelFor(folders, "/Users/ada/shop-app")).toBe("shop-app");
	});
	it("is the last part of a path the list does not hold, and nothing for none", () => {
		expect(folderLabelFor(folders, "/Users/ada/other/place")).toBe("place");
		expect(folderLabelFor(folders, null)).toBeUndefined();
	});
});

it("finds a folder by its name or its path, and marks the chosen one", () => {
	const folders = [
		{ name: "shop-app", path: "/Users/ada/shop-app" },
		{ name: "notes", path: "/Users/ada/work/notes" },
	];
	const rows = (query: string) =>
		folderRows(folders, "/Users/ada/work/notes", query).map((row) => [
			row.name,
			row.selected,
		]);
	expect(rows("")).toEqual([
		["shop-app", false],
		["notes", true],
	]);
	expect(rows(" SHOP ")).toEqual([["shop-app", false]]);
	expect(rows("work")).toEqual([["notes", true]]);
	expect(rows("nothing")).toEqual([]);
});
