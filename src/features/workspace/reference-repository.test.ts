import { expect, it } from "vitest";
import type { Project } from "#/domain/projects";
import { referenceRepository } from "./reference-repository";

const project = (over: Partial<Project>) =>
	({
		id: "p1",
		fullName: "acme/app",
		installationId: 1,
		repositoryId: 9,
		branch: "main",
		...over,
	}) as Project;
const app = project({});
const site = project({ id: "p2", fullName: "acme/site", repositoryId: 10 });
const folder = project({
	id: "p3",
	fullName: "app",
	localFolderId: "f1",
	installationId: 0,
	repositoryId: 0,
} as Partial<Project>);

it("finds the open project's repository first, whatever the letters' case", () => {
	expect(
		referenceRepository({
			fullName: "Acme/App",
			project: app,
			projects: [site, app],
		}),
	).toEqual({
		fullName: "acme/app",
		installationId: 1,
		repositoryId: 9,
		projectId: "p1",
	});
});

it("opens an issue from a chat in a folder on this computer, and one of another project", () => {
	for (const open of [folder, site, null])
		expect(
			referenceRepository({
				fullName: "acme/app",
				project: open,
				projects: [folder, site, app],
			})?.projectId,
		).toBe("p1");
});

it("opens one in a repository no project uses, once GitHub said it can be read", () => {
	const input = { fullName: "acme/docs", project: app, projects: [app] };
	expect(referenceRepository(input)).toBeUndefined();
	expect(
		referenceRepository({
			...input,
			reachable: [
				{ fullName: "acme/docs", installationId: 1, repositoryId: 11 },
			],
		}),
	).toEqual({ fullName: "acme/docs", installationId: 1, repositoryId: 11 });
	expect(
		referenceRepository({ ...input, fullName: "someone/else", reachable: [] }),
	).toBeUndefined();
});
