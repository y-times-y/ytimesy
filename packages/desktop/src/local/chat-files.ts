import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileOpenLabel } from "../../../../src/domain/file-preview.ts";
import { parseGitDiffChanges } from "../../../../src/domain/git-diff.ts";
import type { FileChangeEntry } from "../../../../src/domain/session-item.ts";
import { chatWorktreeToReveal } from "./reveal.ts";

export const MAX_CHAT_FILES = 20_000;
export const MAX_CHAT_FILE_BYTES = 512 * 1024;

/** Directories the file tree never shows, whatever git says. */
const SKIPPED_SEGMENTS = new Set([".git", "node_modules"]);

export type ChatFileListing = { paths: string[]; truncated: boolean };
export type ChatFileRead =
	| { text: string; truncated: boolean; version: string }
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

/**
 * The chat's worktree, or null while it has none: the folder is not a git
 * repository yet (git is set up on the first send) or the worktree is not made
 * yet. Both are ordinary states of a new chat, so listing shows nothing
 * instead of an error. A refused chat or folder still throws.
 */
async function worktreeOrNull(
	folder: unknown,
	sessionId: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
): Promise<string | null> {
	try {
		return await chatWorktreeToReveal(folder, sessionId, allows, env);
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		if (/not a git repository|no folder on this computer yet/i.test(message))
			return null;
		throw error;
	}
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
	const directory = await worktreeOrNull(folder, sessionId, allows, env);
	if (!directory) return { paths: [], truncated: false };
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

/**
 * What the chat's worktree has changed since its last commit (a saved edit,
 * an agent's work not yet committed), one entry per file with its patch: the
 * Diffs tab shows these beside the turns' committed changes. Read-only git.
 */
export async function readChatChanges(
	folder: unknown,
	sessionId: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
): Promise<FileChangeEntry[]> {
	const directory = await worktreeOrNull(folder, sessionId, allows, env);
	if (!directory) return [];
	try {
		const output = await new Promise<string>((resolve, reject) => {
			execFile(
				"git",
				["diff", "HEAD", "-M", "--no-color", "--no-ext-diff", "--"],
				{ cwd: directory, env: env ?? process.env, maxBuffer: 8 * 1024 * 1024 },
				(error, stdout) => (error ? reject(error) : resolve(stdout)),
			);
		});
		return parseGitDiffChanges(output);
	} catch {
		// No commit yet, or a diff too large to hold: Diffs shows the turns' own.
		return [];
	}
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
	return {
		text: bytes.toString("utf8"),
		truncated: false,
		version: versionOf(bytes),
	};
}

export const MAX_CHAT_IMAGE_BYTES = 10 * 1024 * 1024;
export type ChatImageRead = { dataUrl: string } | { tooLarge: true };

/** The image type the bytes themselves say; null for anything else, whatever the file is called. */
function imageType(bytes: Buffer): string | null {
	const ascii = (from: number, to: number) =>
		bytes.subarray(from, to).toString("latin1");
	if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
	if (ascii(0, 3) === "\xff\xd8\xff") return "image/jpeg";
	if (/^GIF8[79]a$/.test(ascii(0, 6))) return "image/gif";
	if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
	if (ascii(4, 8) === "ftyp" && /^avi[fs]$/.test(ascii(8, 12)))
		return "image/avif";
	if (ascii(0, 4) === "\0\0\x01\0") return "image/x-icon";
	return null;
}

/** Where agents put a screenshot that is not part of the project. */
const temporaryFolders = () => [os.tmpdir(), "/tmp"];

/**
 * An image the chat names, for its preview. The page may name a full path
 * here (an agent's screenshot is seldom in the worktree), so what opens is
 * narrow: the real file, after links, is inside the worktree or a temporary
 * folder, and its own bytes are an image's.
 */
export async function readChatImage(
	folder: unknown,
	sessionId: unknown,
	imagePath: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
	maxBytes = MAX_CHAT_IMAGE_BYTES,
	temporary: readonly string[] = temporaryFolders(),
): Promise<ChatImageRead> {
	const directory = await chatWorktreeToReveal(folder, sessionId, allows, env);
	if (typeof imagePath !== "string" || !imagePath || imagePath.includes("\0"))
		throw new Error("Invalid path.");
	let real: string | null = null;
	if (path.isAbsolute(imagePath)) {
		for (const root of [directory, ...temporary]) {
			try {
				const realRoot = fs.realpathSync(root);
				const file = fs.realpathSync(imagePath);
				if (file.startsWith(realRoot + path.sep)) real = file;
			} catch {
				// No such folder or file: the next one, or the refusal below.
			}
		}
	} else real = realInside(directory, cleanRelative(imagePath));
	if (!real) throw new Error("Could not open that image.");
	let bytes: Buffer;
	try {
		const stat = fs.statSync(real);
		if (!stat.isFile()) throw new Error("not a file");
		if (stat.size > maxBytes) return { tooLarge: true };
		bytes = fs.readFileSync(real);
	} catch {
		throw new Error("Could not open that image.");
	}
	const type = imageType(bytes);
	if (!type) throw new Error("This file isn't an image.");
	return { dataUrl: `data:${type};base64,${bytes.toString("base64")}` };
}

/**
 * A worktree file to open outside the app. It is the real file, after links,
 * inside the worktree; `media` is judged on that file's own name, so a link
 * called clip.mp4 cannot start a script.
 */
export async function chatFileToOpen(
	folder: unknown,
	sessionId: unknown,
	filePath: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
): Promise<{ path: string; media: boolean }> {
	const directory = await chatWorktreeToReveal(folder, sessionId, allows, env);
	const named =
		typeof filePath === "string" && path.isAbsolute(filePath)
			? path.relative(directory, filePath)
			: filePath;
	const real = realInside(directory, cleanRelative(named));
	if (!real || !fs.statSync(real).isFile())
		throw new Error("This file is no longer there.");
	return { path: real, media: fileOpenLabel(real) !== "Show in folder" };
}

/** A file's version: the hash of its bytes, so a save can tell the file moved since it was read. */
function versionOf(bytes: Buffer | string) {
	return createHash("sha256").update(bytes).digest("hex");
}

/** What the page's save says about the file it started from. */
export type ChatFileSaveBase = { version: string } | { overwrite: true };
export type ChatFileWrite =
	| { saved: true; version: string }
	/** The file changed on disk since the page read it; nothing was written. */
	| { conflict: true; version: string };

function saveBase(value: unknown): ChatFileSaveBase {
	if (value && typeof value === "object") {
		const { version, overwrite } = value as Record<string, unknown>;
		if (overwrite === true && version === undefined) return { overwrite: true };
		if (typeof version === "string" && /^[0-9a-f]{64}$/.test(version))
			return { version };
	}
	throw new Error("Invalid save.");
}

/** CRLF when most of the file's line breaks are; the page's editor always hands back LF. */
function withFileLineEndings(text: string, original: string) {
	const crlf = (original.match(/\r\n/g) ?? []).length;
	const lf = (original.match(/\n/g) ?? []).length - crlf;
	return crlf > lf ? text.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n") : text;
}

/**
 * Saves the user's edit of one existing text file in a chat's worktree. The
 * page names a folder, the chat and a repo-relative path; the directory is
 * worked out here, and anything outside it, inside `.git`, behind a link, not
 * text or over the cap is refused. The write is a temp file in the same
 * folder renamed over the file (a reader never sees half a file), with the
 * file's mode and line endings. It never commits. A file that changed on disk
 * since the page read it (the running agent wrote it) is not overwritten
 * unless the page says so: the answer is `conflict`.
 */
export async function writeChatFile(
	folder: unknown,
	sessionId: unknown,
	relativePath: unknown,
	text: unknown,
	base: unknown,
	allows: (folder: string) => boolean,
	env?: NodeJS.ProcessEnv,
	maxBytes = MAX_CHAT_FILE_BYTES,
): Promise<ChatFileWrite> {
	const directory = await chatWorktreeToReveal(folder, sessionId, allows, env);
	const relative = cleanRelative(relativePath);
	if (relative.split(/[\\/]/).some((s) => s.toLowerCase() === ".git"))
		throw new Error("Invalid path.");
	const expected = saveBase(base);
	if (typeof text !== "string") throw new Error("Invalid save.");
	const lexical = path.resolve(directory, relative);
	if (!lexical.startsWith(directory + path.sep))
		throw new Error("Invalid path.");
	if (!exists(lexical)) throw new Error("Could not read that file.");
	// Every step on the way is a plain folder or file: no link anywhere.
	const real = realInside(directory, relative);
	if (!real || real !== path.join(fs.realpathSync(directory), relative))
		throw new Error("Invalid path.");
	if (text.includes("\0")) throw new Error("This file isn't text.");
	if (Buffer.byteLength(text) > maxBytes)
		throw new Error("This file is too large to save here.");
	let before: fs.Stats;
	let original: Buffer;
	try {
		before = fs.lstatSync(real);
		if (!before.isFile()) throw new Error("not a file");
	} catch {
		throw new Error("Could not read that file.");
	}
	if (before.size > maxBytes)
		throw new Error("This file is too large to save here.");
	try {
		original = fs.readFileSync(real);
	} catch {
		throw new Error("Could not read that file.");
	}
	if (original.includes(0)) throw new Error("This file isn't text.");
	const current = versionOf(original);
	if ("version" in expected && expected.version !== current)
		return { conflict: true, version: current };
	const output = Buffer.from(
		withFileLineEndings(text, original.toString("utf8")),
	);
	const temporary = path.join(
		path.dirname(real),
		`.${path.basename(real)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
	);
	try {
		const fd = fs.openSync(temporary, "wx", before.mode & 0o7777);
		try {
			fs.writeSync(fd, output);
			fs.fchmodSync(fd, before.mode & 0o7777);
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		// The agent may have written between the read and now: look once more.
		if ("version" in expected) {
			const latest = versionOf(fs.readFileSync(real));
			if (latest !== current) {
				fs.rmSync(temporary, { force: true });
				return { conflict: true, version: latest };
			}
		}
		fs.renameSync(temporary, real);
	} catch {
		fs.rmSync(temporary, { force: true });
		throw new Error("Could not save that file.");
	}
	return { saved: true, version: versionOf(output) };
}
