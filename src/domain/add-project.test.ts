import { describe, expect, it } from "vitest";
import {
	addedProjectBranch,
	addProjectCopy,
	addProjectPhase,
	filterRepositories,
	githubRepositoryListMessage,
	projectChoices,
	projectPickerRows,
	projectPickerSections,
	repositoryChoiceValue,
	singleRepositoryProject,
} from "./add-project";

describe("add project", () => {
	it("keeps named projects sharing a primary repository visible and searchable", () => {
		const repository = {
			installationId: 1,
			repositoryId: 11,
			fullName: "org/web",
			defaultBranch: "main",
		};
		const projects = [
			{ ...repository, id: "one", name: "Product one", branch: "main" },
			{
				...repository,
				id: "two",
				name: "Product two",
				branch: "main",
				repositories: [
					{ ...repository, branch: "main" },
					{
						installationId: 1,
						repositoryId: 12,
						fullName: "org/api",
						branch: "main",
					},
				],
			},
		];
		const rows = projectPickerRows({
			projects,
			repositories: [repository],
			query: "",
		});
		expect(
			rows.filter((row) => row.project).map((row) => row.project?.id),
		).toEqual(["one", "two"]);
		expect(
			projectPickerRows({
				projects,
				repositories: [repository],
				query: "org/api",
			}).map((row) => row.project?.id),
		).toEqual(["two"]);
	});
	it("asks to connect GitHub only when it is not ready, then pick a repo", () => {
		expect(
			addProjectPhase({
				loading: true,
				githubReady: false,
			}),
		).toBe("loading");
		expect(
			addProjectPhase({
				loading: false,
				githubReady: false,
			}),
		).toBe("connect");
		expect(
			addProjectPhase({
				loading: false,
				githubReady: true,
			}),
		).toBe("choose");
		expect(addProjectCopy("choose").description).toContain(
			"Select repositories",
		);
	});

	it("keeps the repository default until a chat submits its first task", () => {
		expect(
			addedProjectBranch({
				fullName: "y-times-y/ytimesy",
				repositoryId: 11,
				defaultBranch: "main",
			}),
		).toBe("main");
	});

	it("filters repositories by name and keeps a stable choice value", () => {
		const repositories = [
			{
				installationId: 1,
				repositoryId: 11,
				fullName: "y-times-y/ytimesy",
				defaultBranch: "master",
			},
			{
				installationId: 1,
				repositoryId: 12,
				fullName: "het/notes",
				defaultBranch: "main",
			},
		];
		expect(filterRepositories(repositories, "yti")).toEqual([repositories[0]]);
		expect(repositoryChoiceValue(repositories[0])).toBe("1:11");
		expect(addProjectCopy("connect").title).toBe("Connect GitHub");
	});

	it("does not present a dropped repository read as a GitHub connection failure", () => {
		expect(
			addProjectPhase({
				loading: false,
				githubReady: false,
				unreachable: true,
			}),
		).toBe("retry");
		expect(addProjectCopy("retry").description).toBe("Couldn't reach GitHub.");
		expect(
			githubRepositoryListMessage({
				query: "",
				loaded: false,
				unreachable: true,
				errorMessage: "Load failed",
			}),
		).toBe("Couldn't reach GitHub.");
		expect(
			githubRepositoryListMessage({
				query: "",
				loaded: false,
				unreachable: false,
				errorMessage: "Reconnect GitHub.",
			}),
		).toBe("Reconnect GitHub.");
		expect(
			githubRepositoryListMessage({
				query: "",
				loaded: false,
				unreachable: false,
				errorMessage: "Connect GitHub to choose repositories.",
			}),
		).toBe("Connect GitHub to choose repositories.");
	});
});

describe("githubRepositoryListMessage", () => {
	it("tells an account without projects to add repositories, not that all are added", () => {
		const loaded = { query: "", loaded: true, unreachable: false };
		expect(githubRepositoryListMessage(loaded)).toBe(
			"Every repository is already a project.",
		);
		expect(githubRepositoryListMessage({ ...loaded, hasProjects: false })).toBe(
			"The ytimesy app reaches no repositories yet. Add some from GitHub.",
		);
	});
});

describe("singleRepositoryProject", () => {
	it("recognizes a repository already added as a named project, but not a group", () => {
		const repository = {
			installationId: 1,
			repositoryId: 11,
			fullName: "org/web",
			defaultBranch: "main",
		};
		const group = {
			...repository,
			id: "group",
			name: "Group",
			branch: "main",
			repositories: [
				{ ...repository, branch: "main" },
				{
					...repository,
					repositoryId: 12,
					fullName: "org/api",
					branch: "main",
				},
			],
		};
		const named = {
			...repository,
			id: "web",
			name: "Web",
			branch: "main",
			repositories: [{ ...repository, branch: "main" }],
		};
		expect(singleRepositoryProject([group], 11)).toBeUndefined();
		expect(singleRepositoryProject([group, named], 11)?.id).toBe("web");
		const sections = projectPickerSections({
			projects: [group, named],
			repositories: [repository],
			query: "",
		});
		expect(sections.repositories).toEqual([]);
		expect(
			sections.projects.map((row) => [row.project?.id, row.fullName]),
		).toEqual([
			["group", "Group"],
			["web", "Web"],
		]);
	});
});

describe("projectPickerSections", () => {
	it("pins the selected project first and keeps unadded repositories in their own section", () => {
		const project = (id: string, fullName: string, repositoryId: number) =>
			({
				id,
				installationId: 1,
				repositoryId,
				fullName,
				branch: "main",
			}) as never;
		const sections = projectPickerSections({
			projects: [project("a", "acme/alpha", 1), project("z", "zeta/zed", 2)],
			repositories: [
				{
					installationId: 1,
					repositoryId: 1,
					fullName: "acme/alpha",
					defaultBranch: "main",
				},
				{
					installationId: 1,
					repositoryId: 3,
					fullName: "acme/beta",
					defaultBranch: "main",
				},
			],
			query: "",
			selectedProjectId: "z",
		});
		expect(sections.projects.map((row) => row.project?.id)).toEqual(["z", "a"]);
		expect(sections.repositories.map((row) => row.fullName)).toEqual([
			"acme/beta",
		]);
	});
});

describe("the project picker's one list", () => {
	const repo = (id: number, fullName: string) => ({
		repositoryId: id,
		installationId: 1,
		fullName,
		branch: "main",
	});
	const projects = [
		{ ...repo(1, "acme/zeta"), id: "p1", name: "Zeta" },
		{ ...repo(2, "acme/api"), id: "p2", name: "api" },
		{ ...repo(3, "other/api"), id: "p3", name: "api" },
		{
			...repo(0, "notes"),
			id: "p4",
			name: "notes",
			localFolderId: "f1",
			repositoryId: 0,
			installationId: 0,
		},
	];

	it("lists every project by name with an empty query, the selected one first", () => {
		const rows = projectChoices({
			projects,
			query: "",
			selectedProjectId: "p1",
		});
		expect(rows.map((row) => row.project.id)).toEqual(["p1", "p2", "p3", "p4"]);
		expect(rows[0]?.selected).toBe(true);
		expect(rows.slice(1).every((row) => !row.selected)).toBe(true);
	});

	it("matches a name, case-insensitively, as a substring", () => {
		const rows = projectChoices({
			projects,
			query: "  ZET ",
			selectedProjectId: undefined,
		});
		expect(rows.map((row) => row.project.id)).toEqual(["p1"]);
	});

	it("matches the owner/repo full name too", () => {
		const rows = projectChoices({
			projects,
			query: "other/",
			selectedProjectId: undefined,
		});
		expect(rows.map((row) => row.project.id)).toEqual(["p3"]);
	});

	it("tells same-named repositories apart by owner; a folder has none", () => {
		const rows = projectChoices({
			projects,
			query: "api",
			selectedProjectId: undefined,
		});
		expect(rows.map((row) => row.owner)).toEqual(["acme", "other"]);
		const folder = projectChoices({
			projects,
			query: "notes",
			selectedProjectId: undefined,
		});
		expect(folder[0]?.owner).toBeUndefined();
		expect(folder[0]?.name).toBe("notes");
	});

	it("is empty when nothing matches", () => {
		expect(
			projectChoices({ projects, query: "nope", selectedProjectId: "p1" }),
		).toEqual([]);
	});
});
