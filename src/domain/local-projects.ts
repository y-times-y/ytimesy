import type { LocalChatsReadBridge } from "./desktop-bridge";
import {
	isLocalProjectId,
	type LocalChatListEntry,
	type LocalProjectEntry,
} from "./local-chat-reads";
import type { Project } from "./projects";
import { isPrimarySuperAgent } from "./super-agents";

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
		ySquaredIds: entry.y2
			? (entry.superAgents?.map((agent) => agent.id) ?? [entry.y2ChatId])
			: [],
		// Its named Super agents (an older app lists none: the one primary).
		...(entry.y2 && entry.superAgents?.length
			? { superAgents: entry.superAgents }
			: {}),
		...(entry.archivedSuperAgents
			? {
					archivesFirstSuperAgent: true,
					// None left: the list still says so, so the person can add one.
					...(entry.y2 ? { superAgents: entry.superAgents ?? [] } : {}),
				}
			: {}),
		...(entry.archivedSuperAgents?.some(isPrimarySuperAgent)
			? { ySquaredArchived: true }
			: {}),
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
 * The folder whose project a new chat's first message makes (local-only mode,
 * this computer): a chat here belongs to its folder's project, whose Super
 * agent reads it. Not the project that happened to be selected: a server
 * project's Super agent runs in the cloud and never sees a chat that lives
 * only on this computer. Null without the mode, for another computer and
 * without a folder.
 */
export function newChatFolderProject(input: {
	readonly localOnly: boolean;
	/** The chat runs on the computer this app runs on. */
	readonly here: boolean;
	readonly place: { readonly folder: string } | null | undefined;
}): string | null {
	if (!input.localOnly || !input.here || !input.place?.folder) return null;
	return input.place.folder;
}

const trimmed = (folder: string) => folder.replace(/[\\/]+$/, "") || folder;

/**
 * The folders of chats that ran on this computer alone and are in no project
 * of it (made before their first message made one), once each: each becomes a
 * project, so its Super agent sees them. Never an import that has not run
 * here, a chat moved to the cloud, or a Super agent.
 */
export function foldersWithoutProject(
	chats: readonly LocalChatListEntry[],
	projects: readonly Pick<LocalProjectEntry, "folder">[],
): readonly string[] {
	const known = new Set(projects.map((project) => trimmed(project.folder)));
	const folders: string[] = [];
	for (const chat of chats) {
		if (!chat.localOnly || chat.movedToCloud || chat.role === "y2") continue;
		if (!chat.folder || isLocalProjectId(chat.projectId)) continue;
		const folder = trimmed(chat.folder);
		if (known.has(folder)) continue;
		known.add(folder);
		folders.push(folder);
	}
	return folders;
}

/**
 * This computer's projects, each with its Super agent. A project made by a
 * chat's first message (a continued session) used to come without one and the
 * page has no switch for it, so one that has none is given it here, once. A
 * chat that ran here in a folder with no project (an earlier page placed it
 * under the selected project) gets its folder's project here too.
 */
export async function projectsWithSuperAgents(
	chats:
		| (Pick<LocalChatsReadBridge, "projects" | "setProjectY2" | "addProject"> &
				Partial<Pick<LocalChatsReadBridge, "list">>)
		| null
		| undefined,
): Promise<readonly LocalProjectEntry[]> {
	const read = async () => (await chats?.projects?.())?.projects ?? [];
	let listed = await read();
	if (chats?.addProject && chats.list) {
		const list = await chats.list().catch(() => null);
		const folders =
			list && "chats" in list && list.chats
				? foldersWithoutProject(list.chats, listed)
				: [];
		if (folders.length) {
			const made = await Promise.all(
				folders.map((folder) => openLocalProject(chats, folder)),
			);
			if (made.some(Boolean)) listed = await read();
		}
	}
	const without = listed.filter((project) => !project.y2);
	if (!without.length || !chats?.setProjectY2) return listed;
	const switched = await Promise.all(
		without.map((project) =>
			chats.setProjectY2?.({ id: project.id, on: true }).catch(() => false),
		),
	);
	return switched.some(Boolean) ? read() : listed;
}
