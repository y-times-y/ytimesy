import type { MemoryProject } from "../memory-layout";

/** `owner/name` from a git remote URL (https, ssh or scp style), or null. */
function remoteName(url: string): string | null {
	const text = url
		.trim()
		.replace(/\.git$/i, "")
		.replace(/\/+$/, "");
	const scp = /^[^/@\s]+@[^:/\s]+:(.+)$/.exec(text);
	const path = scp
		? scp[1]
		: (() => {
				try {
					return new URL(text).pathname;
				} catch {
					return null;
				}
			})();
	if (!path) return null;
	const parts = path.split("/").filter(Boolean);
	if (parts.length < 2) return null;
	const [owner, name] = parts.slice(-2);
	return /^[\w.-]+$/.test(owner) && /^[\w.-]+$/.test(name)
		? `${owner}/${name}`
		: null;
}

/** A stable positive number from text (FNV-1a, 32 bits). */
function fnv(text: string) {
	let hash = 0x811c9dc5;
	for (const char of text) {
		hash ^= char.codePointAt(0) ?? 0;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash || 1;
}

/**
 * The project a chat in `folder` keeps notes for. A repository with an origin
 * remote is `owner/name`, so every clone of it on this computer shares one
 * folder of notes; a folder with none is its own project (named by its last
 * folder and told apart from another folder of that name by a number made
 * from its path).
 */
export function localMemoryProject(input: {
	folder: string;
	remoteUrl: string | null;
}): MemoryProject {
	const remote = input.remoteUrl ? remoteName(input.remoteUrl) : null;
	if (remote)
		return { fullName: remote, name: remote.split("/")[1], repositoryIds: [] };
	const trimmed = input.folder.replace(/[\\/]+$/, "");
	const last = trimmed.split(/[\\/]/).pop() || "project";
	return {
		fullName: `local/${last}`,
		name: last,
		repositoryIds: [fnv(trimmed)],
	};
}
