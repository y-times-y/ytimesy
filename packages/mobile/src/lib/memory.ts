import {
	isMemoryProjectKey,
	keyMatchesProject,
	memoryProjectKey,
	memoryProjectKeys,
	projectKeySlug,
} from "#/domain/memory-layout";
import {
	type MemoryRow,
	memoryRows,
	memoryScopes,
	scopeRows,
	searchMemoryRows,
} from "#/domain/memory-overview";
import type { MemoryFiles } from "#/domain/memory-repo";
import { type Project, projectName } from "./chats";

export type MemorySection = {
	readonly id: string;
	readonly title: string;
	readonly rows: readonly MemoryRow[];
};

const asMemoryKnowsIt = (project: Project) => ({
	fullName: project.fullName,
	name: project.name,
	repositoryIds: project.repositoryId ? [project.repositoryId] : [],
});

/** A project folder by the name its project has now. */
export function memoryProjectTitle(
	key: string,
	projects: readonly Project[],
): string {
	const project = isMemoryProjectKey(key)
		? projects.find((entry) => keyMatchesProject(key, asMemoryKnowsIt(entry)))
		: undefined;
	return project ? projectName(project) : projectKeySlug(key);
}

/** What is in use, Personal first and then by project; always-on rules lead. */
export function memorySections(
	files: MemoryFiles,
	projects: readonly Project[],
	query: string,
	today: string,
): MemorySection[] {
	const inUse = memoryRows(files, today).filter((row) => !row.replaced);
	const rows = query.trim() ? searchMemoryRows(inUse, query) : inUse;
	return memoryScopes(rows)
		.map(({ id, project }) => ({
			id,
			title: project ? memoryProjectTitle(project, projects) : "Personal",
			rows: scopeRows(rows, id).sort((a, b) => Number(b.rule) - Number(a.rule)),
		}))
		.filter((section) => section.rows.length > 0);
}

/** Where a memory can apply: everywhere, or in one cloud project. */
export function memoryChoices(
	files: MemoryFiles,
	projects: readonly Project[],
): { readonly value: string | null; readonly label: string }[] {
	const folders = memoryProjectKeys(files);
	const choices = projects
		.filter(({ computer }) => !computer)
		.map((project) => {
			const known = asMemoryKnowsIt(project);
			return {
				value:
					folders.find((key) => keyMatchesProject(key, known)) ??
					memoryProjectKey(known),
				label: projectName(project),
			};
		})
		.sort((a, b) => a.label.localeCompare(b.label));
	return [{ value: null, label: "Personal" }, ...choices];
}
