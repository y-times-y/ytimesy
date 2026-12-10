import { describe, expect, it } from "vitest";
import {
	projectDisplayName,
	projectFolderName,
	projectMachineRefsToDestroy,
	projectRepositoryName,
	selectedProjectIdAfterDelete,
} from "./projects";

it("uses a named repository group while preserving legacy project labels", () => {
	expect(projectDisplayName({ name: "Product", fullName: "org/web" })).toBe(
		"Product",
	);
	expect(projectDisplayName({ fullName: "org/web" })).toBe("web");
});

describe("projectFolderName", () => {
	it("uses the repository name after the owner", () => {
		expect(projectFolderName("y-times-y/ytimesy")).toBe("ytimesy");
		expect(projectFolderName("ytimesy")).toBe("ytimesy");
	});
});

describe("selectedProjectIdAfterDelete", () => {
	const projects = [{ id: "a" }, { id: "b" }, { id: "c" }];

	it("keeps the open project when another folder is removed", () => {
		expect(
			selectedProjectIdAfterDelete({
				projects,
				selectedProjectId: "b",
				deletedProjectId: "a",
			}),
		).toBe("b");
	});

	it("opens the next remaining project when the open folder is removed", () => {
		expect(
			selectedProjectIdAfterDelete({
				projects,
				selectedProjectId: "a",
				deletedProjectId: "a",
			}),
		).toBe("b");
	});

	it("clears selection when the last project is removed", () => {
		expect(
			selectedProjectIdAfterDelete({
				projects: [{ id: "a" }],
				selectedProjectId: "a",
				deletedProjectId: "a",
			}),
		).toBeUndefined();
	});
});

describe("projectMachineRefsToDestroy", () => {
	it("includes the template and unique session VMs", () => {
		expect(
			projectMachineRefsToDestroy({
				sessionProviderRefs: ["vm-agent", "vm-template", "vm-side", null],
				templateProviderRef: "vm-template",
			}).sort(),
		).toEqual(["vm-agent", "vm-side", "vm-template"]);
	});

	it("returns nothing when the project never started machines", () => {
		expect(
			projectMachineRefsToDestroy({
				sessionProviderRefs: [null, undefined],
				templateProviderRef: null,
			}),
		).toEqual([]);
	});
});

describe("projectRepositoryName", () => {
	const base = {
		id: "p",
		repositoryId: 1,
		installationId: 1,
		branch: "main",
	};
	it("is owner/name for a repository project", () => {
		expect(projectRepositoryName({ ...base, fullName: "acme/api" })).toBe(
			"acme/api",
		);
	});
	it("is null for a folder on a computer, whose fullName is only the folder's name", () => {
		expect(
			projectRepositoryName({
				...base,
				fullName: "my-notes",
				localFolderId: "f1",
			}),
		).toBeNull();
		expect(projectRepositoryName({ ...base, fullName: "my-notes" })).toBeNull();
	});
	it("is null when there is no project", () => {
		expect(projectRepositoryName(undefined)).toBeNull();
		expect(projectRepositoryName(null)).toBeNull();
	});
});
