import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Whether a chat's folder may be allowed for work on this computer without a
 * dialog: the first message of a chat continued from a coding session is the
 * person's intent, but a folder that is gone, cannot be opened, or is far too
 * broad (home, a drive root, a system folder) is never allowed this way.
 * Links are looked through: what a folder points at is what is checked.
 */
export type ChatFolderProblem =
	| "missing"
	| "unreadable"
	| "home"
	| "root"
	| "system";

export type ChatFolderCheck =
	| { readonly ok: true; readonly folder: string }
	| {
			readonly ok: false;
			readonly reason: ChatFolderProblem;
			readonly message: string;
	  };

export type ChatFolderFs = {
	/** The folder with links resolved; throws when it does not exist. */
	realpath(folder: string): string;
	isDirectory(folder: string): boolean;
	canRead(folder: string): boolean;
};

export const CHAT_FOLDER_MESSAGES: Record<ChatFolderProblem, string> = {
	missing: "This folder is gone.",
	unreadable: "ytimesy cannot open this folder.",
	home: "Your home folder is too broad to work in.",
	root: "A whole drive is too broad to work in.",
	system: "System folders are off limits.",
};

export const POSIX_SYSTEM = [
	"/System",
	"/usr",
	"/bin",
	"/sbin",
	"/etc",
	"/private/etc",
	"/dev",
	"/proc",
	"/sys",
	"/boot",
	"/lib",
	"/lib64",
	"/Library",
	"/Applications",
	"/cores",
];
export const WINDOWS_SYSTEM = [
	"c:\\windows",
	"c:\\program files",
	"c:\\program files (x86)",
	"c:\\programdata",
];

const realFs: ChatFolderFs = {
	realpath: (folder) => fs.realpathSync.native(folder),
	isDirectory: (folder) => {
		try {
			return fs.statSync(folder).isDirectory();
		} catch {
			return false;
		}
	},
	canRead: (folder) => {
		try {
			fs.accessSync(folder, fs.constants.R_OK | fs.constants.X_OK);
			fs.readdirSync(folder);
			return true;
		} catch {
			return false;
		}
	},
};

export function checkChatFolder(
	folder: string,
	input: {
		readonly fs?: ChatFolderFs;
		readonly home?: string;
		readonly platform?: NodeJS.Platform;
	} = {},
): ChatFolderCheck {
	const platform = input.platform ?? process.platform;
	const api = platform === "win32" ? path.win32 : path.posix;
	const disk = input.fs ?? realFs;
	const home = input.home ?? os.homedir();
	const refuse = (reason: ChatFolderProblem): ChatFolderCheck => ({
		ok: false,
		reason,
		message: CHAT_FOLDER_MESSAGES[reason],
	});
	const written = api.resolve(folder);
	let real: string;
	try {
		real = disk.realpath(written);
	} catch {
		return refuse("missing");
	}
	if (!disk.isDirectory(real)) return refuse("missing");
	const key = (value: string) => {
		const resolved = api.resolve(value);
		const trimmed =
			resolved.length > api.parse(resolved).root.length
				? resolved.replace(/[\\/]+$/, "")
				: resolved;
		return platform === "win32" ? trimmed.toLowerCase() : trimmed;
	};
	const target = key(real);
	// A drive root, and what the folder written points at when it is one.
	for (const candidate of [key(written), target])
		if (candidate === key(api.parse(candidate).root)) return refuse("root");
	// The home folder, or a folder that holds it (/Users).
	const homeKey = key(home);
	if (target === homeKey || homeKey.startsWith(target + api.sep))
		return refuse("home");
	const system = platform === "win32" ? WINDOWS_SYSTEM : POSIX_SYSTEM;
	if (
		system.some((dir) => {
			const base = platform === "win32" ? dir : key(dir);
			return target === base || target.startsWith(base + api.sep);
		})
	)
		return refuse("system");
	if (!disk.canRead(real)) return refuse("unreadable");
	// The folder as the chat names it: that spelling is what the allowed list is compared with.
	return { ok: true, folder: written };
}
