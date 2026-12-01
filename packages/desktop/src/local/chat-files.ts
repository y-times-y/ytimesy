import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chatWorktreeToReveal } from "./reveal.ts";

export const MAX_CHAT_FILES = 20_000;
export const MAX_CHAT_FILE_BYTES = 512 * 1024;

/** Directories the file tree never shows, whatever git says. */
const SKIPPED_SEGMENTS = new Set([".git", "node_modules"]);

export type ChatFileListing = { paths: string[]; truncated: boolean };
export type ChatFileRead =
	| { text: string; truncated: boolean }
	| { binary: true }
	| { tooLarge: true };

function gitLines(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
	return new Promise<string[]>((resolve, reject) => {
		execFile(
			"git",
			args,
			{ cwd, env: env ?? process.env, maxBuffer: 64 * 1024 * 1024 },
			(error, stdout) => {
				if (error) reject(error);
				else resolve(stdout.split("\0").filter(Boolean));
			},
		);
	});
}

/** The path stays under `root` after links are followed; null when not. */
function realInside(root: string, relative: string): string | null {
	try {
		const realRoot = fs.realpathSync(root);
		const real = fs.realpathSync(path.join(realRoot, relative));
		return real === realRoot || real.startsWith(realRoot + path.sep)
			? real
			: null;
	} catch {
		return null;
	}
}

function cleanRelative(value: unknown): string {
	if (typeof value !== "string" || !value || value.includes("\0"))
		throw new Error("Invalid path.");
	if (
		path.isAbsolute(value) ||
		/^[a-zA-Z]:/.test(value) ||
		value.startsWith("\\")
	)
		throw new Error("Invalid path.");
	if (value.split(/[\\/]/).some((segment) => segment === ".."))
		throw new Error("Invalid path.");
	return value;
}

/**
 * The files of a chat's worktree on this computer (what git tracks plus new
 * files it does not ignore), as relative paths. Never leaves the worktree.
 */
export async function listChatFiles(
	folder: unknown,
	sessionId: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
	limit = MAX_CHAT_FILES,
): Promise<ChatFileListing> {
	const directory = await chatWorktreeToReveal(folder, sessionId, allows, env);
	const listed = await gitLines(
		directory,
		["ls-files", "-z", "-co", "--exclude-standard"],
		env,
	);
	const paths: string[] = [];
	for (const entry of new Set(listed)) {
		if (entry.split("/").some((segment) => SKIPPED_SEGMENTS.has(segment)))
			continue;
		try {
			if (!fs.statSync(path.join(directory, entry)).isFile()) continue;
		} catch {
			// Deleted in the working tree, or a link to nowhere.
			continue;
		}
		if (!realInside(directory, entry)) continue;
		paths.push(entry);
	}
	paths.sort();
	return paths.length > limit
		? { paths: paths.slice(0, limit), truncated: true }
		: { paths, truncated: false };
}

function exists(file: string) {
	try {
		fs.lstatSync(file);
		return true;
	} catch {
		return false;
	}
}

/** One file of a chat's worktree: its text, or why it has none. */
export async function readChatFile(
	folder: unknown,
	sessionId: unknown,
	relativePath: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
	maxBytes = MAX_CHAT_FILE_BYTES,
): Promise<ChatFileRead> {
	const directory = await chatWorktreeToReveal(folder, sessionId, allows, env);
	const relative = cleanRelative(relativePath);
	const lexical = path.resolve(directory, relative);
	if (!lexical.startsWith(directory + path.sep))
		throw new Error("Invalid path.");
	const real = realInside(directory, relative);
	if (!real) {
		if (!exists(lexical)) throw new Error("Could not read that file.");
		throw new Error("Invalid path.");
	}
	let bytes: Buffer;
	try {
		const stat = fs.statSync(real);
		if (!stat.isFile()) throw new Error("not a file");
		if (stat.size > maxBytes) return { tooLarge: true };
		bytes = fs.readFileSync(real);
	} catch {
		throw new Error("Could not read that file.");
	}
	if (bytes.includes(0)) return { binary: true };
	return { text: bytes.toString("utf8"), truncated: false };
}
