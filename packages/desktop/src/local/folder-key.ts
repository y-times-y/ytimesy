import path from "node:path";

/**
 * A folder as the picked-folder list compares it. Windows paths are not case
 * sensitive (`C:\Code\App` is `c:\code\app`) and may end in a separator, so
 * the folder the cloud sends back for a chat can differ in spelling from the
 * one the person picked and still be the same folder. Elsewhere paths are
 * compared as they are (the user's case-insensitive macOS volumes keep the
 * case the picker returned, which is also what the chat stores).
 */
export function folderKey(
	folder: string,
	platform: NodeJS.Platform = process.platform,
) {
	if (platform !== "win32") return path.resolve(folder);
	const resolved = path.win32.resolve(folder);
	const root = path.win32.parse(resolved).root;
	const trimmed =
		resolved.length > root.length ? resolved.replace(/[\\/]+$/, "") : resolved;
	return trimmed.toLowerCase();
}

export function sameFolder(
	a: string,
	b: string,
	platform: NodeJS.Platform = process.platform,
) {
	return folderKey(a, platform) === folderKey(b, platform);
}
