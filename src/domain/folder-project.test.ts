import { expect, it } from "vitest";
import {
	folderForProject,
	folderProjectName,
	parseFolderProjects,
	projectForFolder,
	withFolderProject,
} from "./folder-project";

it("names a folder project by its last part, either separator, trimmed to the limit", () => {
	expect(folderProjectName("/Users/me/code/shop-app/")).toBe("shop-app");
	expect(folderProjectName("C:\\Users\\me\\notes")).toBe("notes");
	expect(folderProjectName("/")).toBe("Folder");
	expect(folderProjectName(`/a/${"x".repeat(300)}`)).toHaveLength(100);
});

it("keeps the folder-to-project mapping on the computer and finds either way", () => {
	const map = withFolderProject({}, "/a/shop", "p1");
	expect(projectForFolder(map, "/a/shop")).toBe("p1");
	expect(projectForFolder(map, "/a/other")).toBeNull();
	expect(folderForProject(map, "p1", [])).toBe("/a/shop");
});

it("without a saved mapping, the one allowed folder with the project's name is its folder", () => {
	const allowed = ["/a/shop", "/b/notes"];
	expect(folderForProject({}, "p1", allowed, "notes")).toBe("/b/notes");
	// Two folders with that name: no guess.
	expect(
		folderForProject({}, "p1", [...allowed, "/c/notes"], "notes"),
	).toBeNull();
	// A mapped folder that is no longer allowed is not offered.
	expect(folderForProject({ "/gone": "p1" }, "p1", allowed, "x")).toBeNull();
});

it("reads damaged storage as empty", () => {
	expect(parseFolderProjects("not json")).toEqual({});
	expect(parseFolderProjects('{"/a":"p","/b":3}')).toEqual({ "/a": "p" });
	expect(parseFolderProjects(null)).toEqual({});
});
