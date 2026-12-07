import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Resolves links and the on-disk spelling of a path that exists; throws when it does not. */
export type RealPath = (folder: string) => string;

const nativeRealPath: RealPath = (folder) => fs.realpathSync.native(folder);

/**
 * The folder with links resolved. For a path that is not there (a folder that
 * was moved or deleted), the nearest existing parent is resolved and the rest
 * kept, so `/var/x/gone` and `/private/var/x/gone` still compare equal.
 */
function resolvedOnDisk(folder: string, real: RealPath): string {
	const parts: string[] = [];
	let current = folder;
	for (;;) {
		try {
			return path.join(real(current), ...parts.reverse());
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return folder;
			parts.push(path.basename(current));
			current = parent;
		}
	}
}

/**
 * A folder as the picked-folder list compares it. The cloud sends a chat's
 * folder back as a string that can differ in spelling from the one the person
 * picked and still be the same folder: a trailing separator, a link
 * (`/var` is `/private/var` on macOS), a different letter case on a volume
 * that ignores case (the disk's own spelling is used), a leading `~`, and on
 * Windows the case and the slash direction. Only the current platform's disk
 * can be asked, so another platform's spelling is compared as written.
 */
export function folderKey(
	folder: string,
	platform: NodeJS.Platform = process.platform,
	real: RealPath = nativeRealPath,
) {
	const expanded =
		folder === "~" || /^~[\\/]/.test(folder)
			? path.join(os.homedir(), folder.slice(1))
			: folder;
	if (platform !== "win32") {
		const resolved = path.resolve(expanded);
		return platform === process.platform
			? resolvedOnDisk(resolved, real)
			: resolved;
	}
	let resolved = path.win32.resolve(expanded);
	if (process.platform === "win32") resolved = resolvedOnDisk(resolved, real);
	const root = path.win32.parse(resolved).root;
	const trimmed =
		resolved.length > root.length ? resolved.replace(/[\\/]+$/, "") : resolved;
	return trimmed.toLowerCase();
}

export function sameFolder(
	a: string,
	b: string,
	platform: NodeJS.Platform = process.platform,
	real: RealPath = nativeRealPath,
) {
	return folderKey(a, platform, real) === folderKey(b, platform, real);
}
