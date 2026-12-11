import type { LocalChatsReadBridge } from "./desktop-bridge";
import type { LocalProjectEntry } from "./local-chat-reads";
import type { Project } from "./projects";

/**
 * A project of this computer (local-only mode, docs/design/local-only-chats.md)
 * as the page lists projects: a folder project with the folder's name. The
 * server holds no row for it; the id is the app's (`local-` and 16 hex digits).
 * Its Y² is the computer's, a chat of the app's own store.
 */
export function localProjectToProject(entry: LocalProjectEntry): Project {
	return {
		id: entry.id,
		name: entry.name,
		repositoryId: 0,
		installationId: 0,
		fullName: entry.name,
		branch: "",
		// A folder project (no repository, no cloud environment).
		localFolderId: entry.id,
		// Its Y² is the computer's own (a chat of the store); a local project has no cloud Y².
		yEnabled: entry.y2,
		ySquaredId: null,
		ySquaredIds: entry.y2 ? [entry.y2ChatId] : [],
	};
}

/** The server's projects, then this computer's. The same list comes back when there are none here. */
export function withLocalProjects(
	projects: readonly Project[],
	local: readonly LocalProjectEntry[],
): readonly Project[] {
	if (local.length === 0) return projects;
	const known = new Set(projects.map((project) => project.id));
	return [
		...projects,
		...local
			.filter((entry) => !known.has(entry.id))
			.map((entry) => localProjectToProject(entry)),
	];
}

/**
 * Makes (or finds) the project of a folder in the app's own store: the folder
 * is the person's, so nothing about it is sent anywhere. Null in a browser, in
 * an app that cannot (older, store closed) and when the app refuses.
 */
export async function openLocalProject(
	chats: Pick<LocalChatsReadBridge, "addProject"> | null | undefined,
	folder: string,
	options: { readonly y2?: false } = {},
): Promise<LocalProjectEntry | null> {
	if (!chats?.addProject) return null;
	return chats
		.addProject({
			folder,
			...(options.y2 === false ? { y2: false as const } : {}),
		})
		.catch(() => null);
}

/**
 * This computer's projects, each with its Super agent. A project made by a
 * chat's first message (a continued session) used to come without one and the
 * page has no switch for it, so one that has none is given it here, once.
 */
export async function projectsWithSuperAgents(
	chats:
		| Pick<LocalChatsReadBridge, "projects" | "setProjectY2">
		| null
		| undefined,
): Promise<readonly LocalProjectEntry[]> {
	const read = async () => (await chats?.projects?.())?.projects ?? [];
	const listed = await read();
	const without = listed.filter((project) => !project.y2);
	if (!without.length || !chats?.setProjectY2) return listed;
	const switched = await Promise.all(
		without.map((project) =>
			chats.setProjectY2?.({ id: project.id, on: true }).catch(() => false),
		),
	);
	return switched.some(Boolean) ? read() : listed;
}
