import type { ChooseChatFolderOutcome } from "../../../../src/domain/desktop-bridge.ts";
import type { ChatFolderCheck, ChatFolderProblem } from "./chat-folder.ts";

/**
 * A chat's recorded folder is a string the cloud (or the import) kept. When it
 * is not a folder this app picked, the person can choose the folder again with
 * the native dialog. Nothing the page sends is allowed by itself: the person
 * picks the path in the dialog, and it is allowed only after it is shown to be
 * the same project as the chat's (same GitHub repository, else the same first
 * commit, else the person confirms the path in a native question).
 */
export type ChooseChatFolderResult = ChooseChatFolderOutcome & {
	readonly reason?: ChatFolderProblem | "different-repository";
};

export type ChooseChatFolderDeps = {
	/** The chat's folder as recorded; never opened for anything but reading its repository. */
	readonly recordedFolder: string;
	/** The chat's project repository (`owner/name`, lower case) when the page knows it. */
	readonly repository: string | null;
	/** The native folder dialog; undefined when closed. */
	readonly pick: (startAt: string | null) => Promise<string | undefined>;
	readonly check: (folder: string) => ChatFolderCheck;
	/** The GitHub repository a folder's remotes point at, or null. */
	readonly repositoryOf: (folder: string) => Promise<string | null>;
	/** A repository's first commit ids (empty for no repository). */
	readonly rootCommits: (folder: string) => Promise<readonly string[]>;
	readonly exists: (folder: string) => boolean;
	/** The native one-line question showing the chosen path. */
	readonly confirm: (folder: string) => Promise<boolean>;
	readonly addFolder: (folder: string) => string;
	readonly addAlias: (recorded: string, picked: string) => void;
};

export async function chooseChatFolder(
	deps: ChooseChatFolderDeps,
): Promise<ChooseChatFolderResult> {
	const recordedThere = deps.exists(deps.recordedFolder);
	const picked = await deps.pick(recordedThere ? deps.recordedFolder : null);
	if (!picked) return { status: "canceled" };
	const checked = deps.check(picked);
	if (!checked.ok)
		return {
			status: "refused",
			reason: checked.reason,
			message: checked.message,
		};
	const folder = checked.folder;
	const different = (
		wanted: string,
		found: string,
	): ChooseChatFolderResult => ({
		status: "refused",
		reason: "different-repository",
		message: `That folder is ${found}, not ${wanted}. Choose the folder of ${wanted}.`,
	});
	const allow = (
		verified: "repository" | "history" | "confirmed",
	): ChooseChatFolderResult => {
		const stored = deps.addFolder(folder);
		deps.addAlias(deps.recordedFolder, stored);
		return { status: "allowed", folder: stored, verified };
	};

	const chosenRepository = await deps.repositoryOf(folder);
	if (deps.repository) {
		if (chosenRepository === deps.repository.toLowerCase())
			return allow("repository");
		if (chosenRepository) return different(deps.repository, chosenRepository);
	} else if (recordedThere) {
		const recordedRepository = await deps.repositoryOf(deps.recordedFolder);
		if (recordedRepository && chosenRepository)
			return recordedRepository === chosenRepository
				? allow("repository")
				: different(recordedRepository, chosenRepository);
	}
	if (recordedThere) {
		const [before, now] = await Promise.all([
			deps.rootCommits(deps.recordedFolder),
			deps.rootCommits(folder),
		]);
		if (before.length && now.length)
			return before.some((id) => now.includes(id))
				? allow("history")
				: different("the chat's project", "a different project");
	}
	return (await deps.confirm(folder))
		? allow("confirmed")
		: { status: "canceled" };
}

/** What the page is told about a chat's folder: usable, not picked on this computer, or gone. */
export function chatFolderStatus(
	folder: string,
	allowedFolder: (folder: string) => string | null,
	exists: (folder: string) => boolean,
): "allowed" | "not-picked" | "gone" {
	if (allowedFolder(folder)) return "allowed";
	// The server's opaque id names a folder only this computer could resolve, and
	// it cannot any more: nothing says the folder is gone, only that it is not set up.
	if (/^folder:[0-9a-f]{24}$/.test(folder)) return "not-picked";
	return exists(folder) ? "not-picked" : "gone";
}
