import { expect, it, vi } from "vitest";
import {
	ensureFolderProject,
	folderForProject,
	folderProjectName,
	openImportedFolderAsProject,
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

it("opens an imported folder as a project: the app allows it first, then the project is made", async () => {
	const order: string[] = [];
	const result = await openImportedFolderAsProject({
		folder: "/a/shop",
		chatId: "c1",
		allow: async (chatId) => {
			order.push(`allow:${chatId}`);
			return { ok: true };
		},
		ensure: async (folder) => {
			order.push(`ensure:${folder}`);
			return "p-new";
		},
	});
	expect(result).toEqual({ ok: true, projectId: "p-new" });
	expect(order).toEqual(["allow:c1", "ensure:/a/shop"]);
});

it("makes no project when the app refuses the folder, and says why in the app's words", async () => {
	const ensure = vi.fn(async () => "p");
	const refused = await openImportedFolderAsProject({
		folder: "/",
		chatId: "c1",
		allow: async () => ({ ok: false, message: "That folder is too broad." }),
		ensure,
	});
	expect(refused).toEqual({ ok: false, message: "That folder is too broad." });
	expect(ensure).not.toHaveBeenCalled();
});

it("an older app that cannot allow a folder still opens the project", async () => {
	const result = await openImportedFolderAsProject({
		folder: "/a/shop",
		chatId: "c1",
		allow: null,
		ensure: async () => "p9",
	});
	expect(result).toEqual({ ok: true, projectId: "p9" });
});

it("a project that cannot be made (the server refuses, or its migration is missing) is a short line, not a crash", async () => {
	const result = await openImportedFolderAsProject({
		folder: "/a/shop",
		chatId: "c1",
		allow: async () => ({ ok: true }),
		ensure: async () => {
			throw new Error('column "kind" of relation "project" does not exist');
		},
	});
	expect(result).toEqual({
		ok: false,
		message: "Could not open this folder as a project.",
	});
});

it("an imported chat's folder becomes its project: found by the saved map, else made once and saved", async () => {
	const create = vi.fn(async (_name: string) => ({ id: "p-new" }));
	const known = await ensureFolderProject({
		folder: "/a/shop",
		map: { "/a/shop": "p1" },
		exists: (id) => id === "p1",
		create,
	});
	expect(known).toEqual({ projectId: "p1", map: { "/a/shop": "p1" } });
	expect(create).not.toHaveBeenCalled();
	// A saved project the server no longer lists is made again.
	const gone = await ensureFolderProject({
		folder: "/a/shop",
		map: { "/a/shop": "p-deleted" },
		exists: () => false,
		create,
	});
	expect(gone).toEqual({ projectId: "p-new", map: { "/a/shop": "p-new" } });
	expect(create).toHaveBeenCalledWith("shop");
	// Without the project list to check against, the saved one is trusted.
	const trusted = await ensureFolderProject({
		folder: "/a/shop",
		map: { "/a/shop": "p1" },
		exists: null,
		create,
	});
	expect(trusted.projectId).toBe("p1");
	expect(create).toHaveBeenCalledTimes(1);
});
