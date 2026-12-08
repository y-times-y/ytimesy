import { describe, expect, it } from "vitest";
import type { LocalProjectEntry } from "./local-chat-reads";
import {
	localProjectToProject,
	openLocalProject,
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
