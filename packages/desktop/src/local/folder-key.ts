import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Resolves links and the on-disk spelling of a path that exists; throws when it does not. */
export type RealPath = (folder: string) => string;

const OPAQUE_FOLDER_ID = /^folder:[0-9a-f]{24}$/;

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
	// The server's opaque id for a folder is a key as it is, not a relative path.
	if (OPAQUE_FOLDER_ID.test(folder)) return folder;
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

/**
 * The other ways the picker may have spelled a picked folder when a chat was
 * made in it: as stored, with links resolved, and (macOS) with or without the
 * `/private` that `/var`, `/tmp` and `/etc` links hide. The server holds an
 * id made from one exact spelling, so the list names each of these.
 */
export function folderSpellings(
	folder: string,
	platform: NodeJS.Platform = process.platform,
	real: RealPath = nativeRealPath,
): string[] {
	const found = new Set<string>([folder]);
	if (platform !== process.platform || platform === "win32") return [...found];
	const resolved = resolvedOnDisk(path.resolve(folder), real);
	found.add(resolved);
	if (platform === "darwin") {
		for (const spelling of [...found]) {
			if (spelling.startsWith("/private/"))
				found.add(spelling.slice("/private".length));
			else found.add(`/private${spelling}`);
		}
	}
	return [...found];
}

export function sameFolder(
	a: string,
	b: string,
	platform: NodeJS.Platform = process.platform,
	real: RealPath = nativeRealPath,
) {
	return folderKey(a, platform, real) === folderKey(b, platform, real);
}

/**
 * Whether `folder` is one of the picked folders, in any spelling the same
 * folder can have (a link such as /tmp for /private/tmp, a trailing separator,
 * a different letter case on a volume that ignores case). The runner asks this
 * before it works in a chat's folder: a plain path comparison refused a folder
 * the person had picked ("This computer did not pick this chat's folder").
 */
export function folderIsPicked(
	picked: Iterable<string>,
	folder: string,
	platform: NodeJS.Platform = process.platform,
	real: RealPath = nativeRealPath,
) {
	const key = folderKey(folder, platform, real);
	for (const item of picked)
		if (folderKey(item, platform, real) === key) return true;
	return false;
}
