/**
 * A folder on this computer as a project (desktop app, no GitHub). The server
 * holds only the project (a name and an opaque handle); which folder it is
 * stays here, on the computer: a map from the folder's path to the project id,
 * kept by the app's page. Migration 20261205000000.
 */

/** The project's name: the folder's last part (either separator), at most 100 characters. */
export function folderProjectName(folder: string) {
	const last =
		folder
			.split(/[\\/]+/)
			.filter(Boolean)
			.at(-1) ?? "";
	return (last.trim() || "Folder").slice(0, 100);
}

/** Folder path to project id. */
export type FolderProjects = Readonly<Record<string, string>>;

export const FOLDER_PROJECTS_KEY = "ytimesy:folder-projects";
/** Fired on the window when the map above changed (a folder became a project). */
export const FOLDER_PROJECTS_EVENT = "ytimesy:folder-projects-changed";

export function parseFolderProjects(raw: string | null): FolderProjects {
	try {
		const value: unknown = raw ? JSON.parse(raw) : {};
		if (!value || typeof value !== "object") return {};
		return Object.fromEntries(
			Object.entries(value).filter(
				(entry): entry is [string, string] => typeof entry[1] === "string",
			),
		);
	} catch {
		return {};
	}
}

/** The map this computer keeps (the server never sees a path); empty without storage. */
export function readFolderProjects() {
	try {
		return parseFolderProjects(localStorage.getItem(FOLDER_PROJECTS_KEY));
	} catch {
		return {};
	}
}

export function withFolderProject(
	map: FolderProjects,
	folder: string,
	projectId: string,
): FolderProjects {
	return { ...map, [folder]: projectId };
}

export function projectForFolder(map: FolderProjects, folder: string) {
	return map[folder] ?? null;
}

/**
 * The folder a folder project works in: the one saved for it (if this
 * computer still allows it), else the only allowed folder with the project's
 * name. Null when neither: the person picks the folder again.
 */
export function folderForProject(
	map: FolderProjects,
	projectId: string,
	allowed: readonly string[],
	name?: string,
): string | null {
	const saved = Object.entries(map).find(([, id]) => id === projectId)?.[0];
	if (saved)
		return allowed.length === 0 || allowed.includes(saved) ? saved : null;
	if (!name) return null;
	const named = allowed.filter((folder) => folderProjectName(folder) === name);
	return named.length === 1 ? (named[0] ?? null) : null;
}

/**
 * "Open as project" on an imported folder: the app allows the folder first
 * (by one of its imported chats; it refuses one that is gone or too broad),
 * then the folder's project is made or found. A failure is one short line,
 * never a throw: the server may refuse, or lack the folder-project migration.
 */
export async function openImportedFolderAsProject(input: {
	readonly folder: string;
	readonly chatId: string;
	/** The app's allow step; null in an older app (the project is made without it). */
	readonly allow:
		| ((
				chatId: string,
		  ) => Promise<
				{ readonly ok: true } | { readonly ok: false; readonly message: string }
		  >)
		| null;
	readonly ensure: (folder: string) => Promise<string>;
}): Promise<
	| { readonly ok: true; readonly projectId: string }
	| { readonly ok: false; readonly message: string }
> {
	try {
		const allowed = input.allow ? await input.allow(input.chatId) : null;
		if (allowed && !allowed.ok) return { ok: false, message: allowed.message };
		return { ok: true, projectId: await input.ensure(input.folder) };
	} catch {
		return { ok: false, message: "Could not open this folder as a project." };
	}
}

/**
 * The project of a folder, made once: the one this computer saved for it when
 * the server still lists it (`exists` null: the list is not at hand, so the
 * saved one is trusted), else a new folder project named after the folder.
 * Returns the map to save. The same step "Open a folder" and an imported
 * chat's first message take.
 */
export async function ensureFolderProject(input: {
	readonly folder: string;
	readonly map: FolderProjects;
	readonly exists: ((projectId: string) => boolean) | null;
	readonly create: (name: string) => Promise<{ readonly id: string }>;
}): Promise<{ projectId: string; map: FolderProjects }> {
	const saved = projectForFolder(input.map, input.folder);
	if (saved && (input.exists === null || input.exists(saved)))
		return { projectId: saved, map: input.map };
	const made = await input.create(folderProjectName(input.folder));
	return {
		projectId: made.id,
		map: withFolderProject(input.map, input.folder, made.id),
	};
}
