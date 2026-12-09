import { expect, it, vi } from "vitest";
import {
	ensureFolderProject,
	folderForProject,
	folderProjectName,
	folderProjectRefusal,
	localFolderChoice,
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

it("refuses a folder project the server would hold only where the app keeps it itself", () => {
	expect(
		folderProjectRefusal({
			desktopApp: true,
			localDevices: true,
			localOnly: false,
		}),
	).toBeNull();
	// A browser, or an account without local chats: not available at all.
	expect(
		folderProjectRefusal({
			desktopApp: false,
			localDevices: true,
			localOnly: false,
		}),
	).toMatch(/not available/);
	expect(
		folderProjectRefusal({
			desktopApp: true,
			localDevices: false,
			localOnly: false,
		}),
	).toMatch(/not available/);
	// Local-only: the folder's name is never written to the server.
	expect(
		folderProjectRefusal({
			desktopApp: true,
			localDevices: true,
			localOnly: true,
		}),
	).toMatch(/stay on this computer/);
});

it("a folder picked in the chip wins over the selected folder project's own folder, until the project changes", () => {
	const allowed = ["/a/alpha", "/a/bravo"];
	const input = {
		projectFolder: "/a/alpha",
		projectId: "p-alpha",
		deviceId: "d1",
		allowed,
	};
	// Nothing picked: the project's folder.
	expect(localFolderChoice({ ...input, pick: null })).toBe("/a/alpha");
	// Bravo picked while Alpha's project is selected: Bravo, not Alpha again.
	const pick = { deviceId: "d1", folder: "/a/bravo", projectId: "p-alpha" };
	expect(localFolderChoice({ ...input, pick })).toBe("/a/bravo");
	// Another project selected afterwards: the pick belongs to the old one.
	expect(
		localFolderChoice({
			...input,
			projectId: "p-charlie",
			projectFolder: "/a/alpha",
			pick,
		}),
	).toBe("/a/alpha");
	// A pick on another computer, or a folder no longer allowed, is not used.
	expect(
		localFolderChoice({ ...input, pick: { ...pick, deviceId: "d2" } }),
	).toBe("/a/alpha");
	expect(
		localFolderChoice({ ...input, pick: { ...pick, folder: "/gone" } }),
	).toBe("/a/alpha");
	// No project folder: the first allowed one.
	expect(localFolderChoice({ ...input, projectFolder: null, pick: null })).toBe(
		"/a/alpha",
	);
});
