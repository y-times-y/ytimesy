import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { POSIX_SYSTEM, WINDOWS_SYSTEM } from "./chat-folder.ts";

/**
 * A continued coding session whose folder is gone from this computer: the
 * first message creates it, so the chat just works. `planChatFolder` decides
 * whether that is safe (it only reads) and `ensureChatFolder` makes it.
 * Nothing is deleted, no link is followed out of the home folder, and a path
 * that is not safe never gets a folder made at it: the work moves to
 * ~/ytimesy/<name> instead, or the path is refused when it is a drive root,
 * a system folder, relative, or a file.
 */
export type EnsureFolderFs = {
	/** What is at the path (a link counts as what it points at); null when nothing is. */
	stat(target: string): {
		readonly isDirectory: boolean;
		readonly uid: number | null;
	} | null;
	/** The path with every link resolved; throws when it does not exist. */
	realpath(target: string): string;
	/** Makes the folder and any missing parents. */
	mkdirp(target: string): void;
};

export type FolderPlan =
	| { readonly kind: "exists"; readonly folder: string }
	| {
			readonly kind: "create";
			readonly folder: string;
			/** The original path was not safe to create: this is the app's own place instead. */
			readonly fallback: boolean;
	  }
	| { readonly kind: "refused"; readonly message: string };

export type EnsureFolderDeps = {
	readonly fs?: EnsureFolderFs;
	readonly home?: string;
	readonly platform?: NodeJS.Platform;
	/** The signed-in user's id (a folder outside home must be in one that is theirs). */
	readonly uid?: number | null;
};

export type EnsureFolderResult =
	| {
			readonly ok: true;
			readonly folder: string;
			readonly created: boolean;
			readonly fallback: boolean;
	  }
	| { readonly ok: false; readonly message: string };

const realFs: EnsureFolderFs = {
	stat: (target) => {
		try {
			const info = fs.statSync(target);
			return { isDirectory: info.isDirectory(), uid: info.uid };
		} catch {
			try {
				// A dangling link is something there, not a place to create through.
				const link = fs.lstatSync(target);
				return { isDirectory: false, uid: link.uid };
			} catch {
				return null;
			}
		}
	},
	realpath: (target) => fs.realpathSync.native(target),
	mkdirp: (target) => {
		fs.mkdirSync(target, { recursive: true });
	},
};

export const FALLBACK_FOLDER_NAME = "ytimesy";

function pathTools(platform: NodeJS.Platform) {
	const api = platform === "win32" ? path.win32 : path.posix;
	const key = (value: string) => {
		const resolved = api.resolve(value);
		const trimmed =
			resolved.length > api.parse(resolved).root.length
				? resolved.replace(/[\\/]+$/, "")
				: resolved;
		return platform === "win32" ? trimmed.toLowerCase() : trimmed;
	};
	const inside = (child: string, parent: string) => {
		const c = key(child);
		const p = key(parent);
		return c === p || c.startsWith(p.endsWith(api.sep) ? p : p + api.sep);
	};
	const system = (platform === "win32" ? WINDOWS_SYSTEM : POSIX_SYSTEM).map(
		(dir) => (platform === "win32" ? dir : key(dir)),
	);
	const isSystem = (value: string) => system.some((dir) => inside(value, dir));
	return { api, key, inside, isSystem };
}

function currentUid() {
	return typeof process.getuid === "function" ? process.getuid() : null;
}

/** Decides what to do about a session's folder. Reads only; makes nothing. */
export function planChatFolder(
	folder: string,
	deps: EnsureFolderDeps = {},
): FolderPlan {
	const platform = deps.platform ?? process.platform;
	const disk = deps.fs ?? realFs;
	const home = deps.home ?? os.homedir();
	const uid = deps.uid !== undefined ? deps.uid : currentUid();
	const { api, key, inside, isSystem } = pathTools(platform);
	if (typeof folder !== "string" || !folder || !api.isAbsolute(folder))
		return { kind: "refused", message: "That folder path is not usable." };
	const written = api.resolve(folder);
	const name = api.basename(written) || "the folder";
	if (key(written) === key(api.parse(written).root))
		return {
			kind: "refused",
			message: "A whole drive is too broad to work in.",
		};
	if (isSystem(written))
		return { kind: "refused", message: "System folders are off limits." };

	const there = disk.stat(written);
	if (there)
		return there.isDirectory
			? { kind: "exists", folder: written }
			: { kind: "refused", message: `${name} is a file, not a folder.` };

	let realHome = home;
	try {
		realHome = disk.realpath(home);
	} catch {}
	const fallbackFolder = api.join(home, FALLBACK_FOLDER_NAME, name);
	const fallback = (): FolderPlan => {
		const at = disk.stat(fallbackFolder);
		if (at && !at.isDirectory)
			return { kind: "refused", message: `${name} is a file, not a folder.` };
		return at
			? { kind: "exists", folder: fallbackFolder }
			: { kind: "create", folder: fallbackFolder, fallback: true };
	};

	// The nearest part of the path that exists; what it really is decides.
	let ancestor = api.dirname(written);
	let found = disk.stat(ancestor);
	while (!found && api.dirname(ancestor) !== ancestor) {
		ancestor = api.dirname(ancestor);
		found = disk.stat(ancestor);
	}
	if (!found?.isDirectory) return fallback();
	let realAncestor: string;
	try {
		realAncestor = disk.realpath(ancestor);
	} catch {
		return fallback();
	}
	if (
		isSystem(realAncestor) ||
		key(realAncestor) === key(api.parse(realAncestor).root)
	)
		return fallback();
	// Inside the home folder, by what it really is (a link out of it does not count).
	if (inside(realAncestor, realHome) && inside(written, home))
		return { kind: "create", folder: written, fallback: false };
	// Elsewhere (a drive the person owns): one new folder directly in a folder
	// that is theirs; a deeper missing path is not rebuilt.
	if (
		!inside(written, home) &&
		key(api.dirname(written)) === key(ancestor) &&
		uid !== null &&
		found.uid === uid
	)
		return { kind: "create", folder: written, fallback: false };
	return fallback();
}

/** Creates a session's folder when the plan says it is safe; says what the chat works in. */
export function ensureChatFolder(
	folder: string,
	deps: EnsureFolderDeps = {},
): EnsureFolderResult {
	const disk = deps.fs ?? realFs;
	const plan = planChatFolder(folder, deps);
	if (plan.kind === "refused") return { ok: false, message: plan.message };
	if (plan.kind === "exists")
		return { ok: true, folder: plan.folder, created: false, fallback: false };
	const platform = deps.platform ?? process.platform;
	const { api, inside } = pathTools(platform);
	const failed = {
		ok: false as const,
		message: `Could not create ${api.basename(plan.folder) || "the folder"}.`,
	};
	try {
		disk.mkdirp(plan.folder);
		// What was made must be where the plan said, not reached through a link that appeared meanwhile.
		if (plan.fallback || inside(plan.folder, deps.home ?? os.homedir())) {
			let realHome = deps.home ?? os.homedir();
			try {
				realHome = disk.realpath(realHome);
			} catch {}
			if (!inside(disk.realpath(plan.folder), realHome)) return failed;
		}
	} catch {
		return failed;
	}
	return {
		ok: true,
		folder: plan.folder,
		created: true,
		fallback: plan.fallback,
	};
}
