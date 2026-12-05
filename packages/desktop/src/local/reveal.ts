import fs from "node:fs";
import { chatWorktreeDirectory } from "../../../../src/server/jobs/device-workspace.ts";

const SESSION_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The chat's worktree directory to show in the file manager. The page names
 * only a folder and a chat id: the path is worked out here from a folder this
 * computer picked, never taken from the page. Throws for anything else.
 */
export async function chatWorktreeToReveal(
	folder: unknown,
	sessionId: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
) {
	if (typeof folder !== "string" || typeof sessionId !== "string")
		throw new Error("Invalid chat.");
	if (!SESSION_ID.test(sessionId)) throw new Error("Invalid chat.");
	if (!allows(folder))
		throw new Error("This computer did not pick that folder.");
	let directory: string;
	try {
		directory = await chatWorktreeDirectory(folder, sessionId, env);
	} catch (error) {
		// A folder that is not a git repository yet (git is set up on the first
		// send) has no chat worktree either: the same plain answer, not git's text.
		if (/not a git repository/i.test(String((error as Error)?.message)))
			throw new Error("This chat has no folder on this computer yet.");
		throw error;
	}
	if (!fs.existsSync(directory))
		throw new Error("This chat has no folder on this computer yet.");
	return directory;
}
