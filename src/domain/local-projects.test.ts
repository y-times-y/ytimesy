import { describe, expect, it, vi } from "vitest";
import type { LocalProjectEntry } from "./local-chat-reads";
import {
	foldersWithoutProject,
	localProjectToProject,
	newChatFolderProject,
	openLocalProject,
	projectsWithSuperAgents,
	withLocalProjects,
} from "./local-projects";
import type { Project } from "./projects";

const shop: LocalProjectEntry = {
	id: "local-0123456789abcdef",
	name: "shop-app",
	folder: "/work/shop-app",
	y2: true,
	y2ChatId: "11111111-1111-4111-8111-111111111111",
};
const server: Project = {
	id: "22222222-2222-4222-8222-222222222222",
	name: "ytimesy",
	repositoryId: 7,
	installationId: 9,
	fullName: "y-times-y/ytimesy",
	branch: "main",
	yEnabled: true,
	ySquaredId: "33333333-3333-4333-8333-333333333333",
};

describe("a project of this computer, as the page lists projects", () => {
	it("is a folder project with the folder's name, no repository and no server handle", () => {
		const project = localProjectToProject(shop);
		expect(project.id).toBe(shop.id);
		expect(project.name).toBe("shop-app");
		expect(project.repositoryId).toBe(0);
		expect(project.installationId).toBe(0);
		// A folder project (localFolderId set): nothing in the page treats it as a repository.
		expect(project.localFolderId).toBe(shop.id);
		// The path is the computer's own; the page's project carries only the name.
		expect(JSON.stringify(project)).not.toContain("/work/shop-app");
	});

	it("whose first Super agent is archived waits for none, and an older app offers no archive for it", () => {
		const first = {
			id: shop.y2ChatId,
			projectId: shop.id,
			name: null,
			role: null,
			rank: 0,
			askFirst: false,
		};
		const live = localProjectToProject({
			...shop,
			superAgents: [first],
			archivedSuperAgents: [],
		});
		expect(live.archivesFirstSuperAgent).toBe(true);
		expect(live.ySquaredArchived).toBeUndefined();
		const archived = localProjectToProject({
			...shop,
			superAgents: [],
			archivedSuperAgents: [first],
		});
		expect(archived).toMatchObject({
			yEnabled: true,
			ySquaredArchived: true,
			ySquaredIds: [],
			superAgents: [],
		});
		const older = localProjectToProject({ ...shop, superAgents: [first] });
		expect(older.archivesFirstSuperAgent).toBeUndefined();
	});

	it("has the computer's Y2 when the project has one, and never a cloud Y2", () => {
		const on = localProjectToProject({ ...shop, y2: true });
		expect(on.yEnabled).toBe(true);
		expect(on.ySquaredIds).toEqual([shop.y2ChatId]);
		expect(on.ySquaredId).toBeNull();
		const off = localProjectToProject({ ...shop, y2: false });
		expect(off.yEnabled).toBe(false);
		expect(off.ySquaredIds).toEqual([]);
		expect(off.ySquaredId).toBeNull();
	});

	it("is opened through the app, and an app that cannot says so with null", async () => {
		const asked: string[] = [];
		const chats = {
			addProject: async (input: { folder: string }) => {
				asked.push(input.folder);
				return shop;
			},
		};
		expect(await openLocalProject(chats, "/work/shop-app")).toEqual(shop);
		expect(asked).toEqual(["/work/shop-app"]);
		expect(await openLocalProject(null, "/work/a")).toBeNull();
		expect(await openLocalProject({}, "/work/a")).toBeNull();
		expect(
			await openLocalProject(
				{ addProject: () => Promise.reject(new Error("closed")) },
				"/work/a",
			),
		).toBeNull();
	});

	it("is listed after the server's projects and never replaces one", () => {
		const merged = withLocalProjects([server], [shop]);
		expect(merged.map((p) => p.id)).toEqual([server.id, shop.id]);
		expect(withLocalProjects([server], [])).toEqual([server]);
		// Without local projects the very same list comes back (no re-render churn).
		const list = [server];
		expect(withLocalProjects(list, [])).toBe(list);
	});
});

describe("every project of this computer has a Super agent", () => {
	const entry = (id: string, y2: boolean) =>
		({ id, y2 }) as unknown as LocalProjectEntry;

	it("turns it on for a project that has none, and reads the list again", async () => {
		const setProjectY2 = vi.fn(async () => true);
		let reads = 0;
		const projects = vi.fn(async () => {
			reads += 1;
			return {
				projects: [entry("a", true), entry("b", reads > 1)],
			} as never;
		});
		const listed = await projectsWithSuperAgents({ projects, setProjectY2 });
		expect(setProjectY2).toHaveBeenCalledTimes(1);
		expect(setProjectY2).toHaveBeenCalledWith({ id: "b", on: true });
		expect(projects).toHaveBeenCalledTimes(2);
		expect(listed.every((project) => project.y2)).toBe(true);
	});

	it("changes nothing when all have one, in an older app, or in a browser", async () => {
		const setProjectY2 = vi.fn(async () => true);
		const all = vi.fn(async () => ({ projects: [entry("a", true)] }) as never);
		await projectsWithSuperAgents({ projects: all, setProjectY2 });
		expect(setProjectY2).not.toHaveBeenCalled();
		expect(all).toHaveBeenCalledTimes(1);
		// An older app cannot switch it: the list is returned as it is.
		const off = vi.fn(async () => ({ projects: [entry("b", false)] }) as never);
		expect(await projectsWithSuperAgents({ projects: off })).toHaveLength(1);
		expect(await projectsWithSuperAgents(undefined)).toEqual([]);
	});
});

describe("a chat on this computer belongs to its folder's project (local-only mode)", () => {
	const place = { deviceId: "this-computer", folder: "/work/shop-app" };

	it("a new chat's first message here makes its folder's project, whatever project was selected", () => {
		expect(newChatFolderProject({ localOnly: true, here: true, place })).toBe(
			"/work/shop-app",
		);
	});

	it("not without the mode, not for another computer, not without a folder", () => {
		expect(
			newChatFolderProject({ localOnly: false, here: true, place }),
		).toBeNull();
		expect(
			newChatFolderProject({ localOnly: true, here: false, place }),
		).toBeNull();
		expect(
			newChatFolderProject({ localOnly: true, here: true, place: undefined }),
		).toBeNull();
	});

	const chat = (
		id: string,
		fields: Partial<{
			folder: string;
			projectId: string;
			localOnly: boolean;
			role: "y2";
			movedToCloud: boolean;
		}>,
	) => ({
		id,
		title: id,
		state: "idle",
		updatedAt: 1,
		itemsRev: 1,
		complete: true,
		...fields,
	});

	it("finds the folders of chats that ran here with no project of this computer, once each", () => {
		const folders = foldersWithoutProject(
			[
				chat("a", { localOnly: true, folder: "/work/blog" }),
				chat("b", { localOnly: true, folder: "/work/blog/" }),
				// Listed under a server project by its empty draft row: still no project here.
				chat("c", {
					localOnly: true,
					folder: "/work/api",
					projectId: "22222222-2222-4222-8222-222222222222",
				}),
				// Already in a project of this computer.
				chat("d", {
					localOnly: true,
					folder: "/work/shop-app",
					projectId: shop.id,
				}),
				// Not a chat that ran here alone: an import never run, a moved chat, a Super agent.
				chat("e", { folder: "/work/imported" }),
				chat("f", {
					localOnly: true,
					folder: "/work/moved",
					movedToCloud: true,
				}),
				chat("g", { localOnly: true, folder: "/work/y2", role: "y2" }),
				chat("h", { localOnly: true }),
			],
			[shop],
		);
		expect(folders).toEqual(["/work/blog", "/work/api"]);
	});

	it("makes those folders' projects (each with its Super agent) when the projects are listed", async () => {
		let made = false;
		const projects = vi.fn(async () => ({
			projects: made
				? [shop, { ...shop, id: "local-blog", folder: "/work/blog" }]
				: [shop],
		}));
		const addProject = vi.fn(async (input: { folder: string }) => {
			made = true;
			return { ...shop, id: "local-blog", folder: input.folder };
		});
		const list = vi.fn(async () => ({
			available: true as const,
			chats: [chat("a", { localOnly: true, folder: "/work/blog" })],
		}));
		const listed = await projectsWithSuperAgents({
			projects,
			addProject,
			list,
		} as never);
		expect(addProject).toHaveBeenCalledWith({ folder: "/work/blog" });
		expect(addProject.mock.calls[0]?.[0]).not.toHaveProperty("y2");
		expect(listed.map((project) => project.folder)).toEqual([
			"/work/shop-app",
			"/work/blog",
		]);
	});
});
