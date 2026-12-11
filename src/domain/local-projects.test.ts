import { describe, expect, it, vi } from "vitest";
import type { LocalProjectEntry } from "./local-chat-reads";
import {
	localProjectToProject,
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
