import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
	MemoryCommitOutcome,
	MemorySnapshot,
	MemoryStore,
} from "#/domain/memory-core/store";
import {
	type MemoryChange,
	type MemoryFiles,
	memoryPath,
} from "#/domain/memory-repo";

/**
 * The memory repo's files on this computer: plain Markdown in the same layout
 * the hosted repo uses (MEMORY.md, personal/, projects/<key>/), in a folder the
 * app owns, plus a local git repo when git exists. Nothing here touches the
 * network. It is the files backend of the shared memory core
 * (src/domain/memory-core).
 *
 * Safety: every written path is a plain relative `.md` path under the root
 * (no `..`, no absolute path, no `.git`), and neither reads nor writes follow
 * a symlink, so a note can never reach, or be made to overwrite, a file
 * outside the folder.
 */

const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 2000;
const GIT_TIMEOUT_MS = 20_000;
/**
 * The repo is the app's own, not the user's: its commits carry this
 * non-routable address (the `.invalid` TLD never resolves, so no account
 * anywhere can claim it) and the user's git configuration is not read.
 */
const GIT_IDENTITY = {
	GIT_AUTHOR_NAME: "ytimesy memory",
	GIT_AUTHOR_EMAIL: "memory@ytimesy.invalid",
	GIT_COMMITTER_NAME: "ytimesy memory",
	GIT_COMMITTER_EMAIL: "memory@ytimesy.invalid",
};

type Run = (
	args: readonly string[],
) => Promise<{ ok: boolean; stdout: string }>;

function gitRunner(root: string): Run {
	const env = {
		...process.env,
		...GIT_IDENTITY,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
		GIT_OPTIONAL_LOCKS: "0",
	};
	return (args) =>
		new Promise((resolve) =>
			execFile(
				"git",
				[
					"-c",
					"core.hooksPath=/dev/null",
					"-c",
					"commit.gpgsign=false",
					"-c",
					"core.autocrlf=false",
					...args,
				],
				{
					cwd: root,
					env,
					timeout: GIT_TIMEOUT_MS,
					killSignal: "SIGKILL",
					maxBuffer: 8 * 1024 * 1024,
				},
				(error, stdout) => resolve({ ok: !error, stdout: String(stdout) }),
			),
		);
}

let gitAvailable: Promise<boolean> | undefined;
function hasGit() {
	gitAvailable ??= new Promise((resolve) =>
		execFile("git", ["--version"], { timeout: 10_000 }, (error) =>
			resolve(!error),
		),
	);
	return gitAvailable;
}

/** One writer at a time per folder within this process; cross-process races are caught as conflicts. */
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(root: string, work: () => Promise<T>): Promise<T> {
	const previous = locks.get(root) ?? Promise.resolve();
	const next = previous.then(work, work);
	locks.set(
		root,
		next.catch(() => undefined),
	);
	return next;
}

function isInside(root: string, target: string) {
	const relative = path.relative(root, target);
	return (
		relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
	);
}

/** The path as the repo names it, or throws: strict, so nothing is "fixed up" into a different file. */
function checkedPath(raw: string) {
	const clean = memoryPath(raw);
	if (!clean || clean !== raw || !clean.endsWith(".md"))
		throw new Error(`Not a memory path: ${raw.slice(0, 80)}`);
	return clean;
}

/** Throws when any existing part of `target` below `root` is a symlink. */
function assertNoSymlink(root: string, target: string) {
	let current = root;
	const rest = path.relative(root, target).split(path.sep);
	for (const part of rest) {
		current = path.join(current, part);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(current);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			throw error;
		}
		if (stat.isSymbolicLink())
			throw new Error("Memory does not follow symbolic links.");
	}
}

function readFiles(root: string): MemoryFiles {
	const files: MemoryFiles = {};
	const walk = (directory: string, prefix: string) => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(directory, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (Object.keys(files).length >= MAX_FILES) return;
			const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
			// Dirent says what the entry itself is: a symlink is neither.
			if (entry.isDirectory()) walk(path.join(directory, entry.name), relative);
			else if (entry.isFile() && entry.name.endsWith(".md")) {
				const full = path.join(directory, entry.name);
				try {
					if (fs.statSync(full).size > MAX_FILE_BYTES) continue;
					files[relative] = fs.readFileSync(full, "utf8");
				} catch {
					// Unreadable: left out.
				}
			}
		}
	};
	walk(root, "");
	return files;
}

export type LocalMemoryCommit = {
	hash: string;
	message: string;
	committedAt: number;
};

/**
 * `git`: true uses git when it is installed, false never does (tests, a
 * machine without git). Either way the files are the source of truth: a git
 * failure never fails a write.
 */
export function localMemoryFiles(options: { root: string; git?: boolean }) {
	const root = path.resolve(options.root);
	const run = gitRunner(root);
	let repoReady: Promise<boolean> | undefined;
	const gitReady = async () => {
		if (options.git === false || !(await hasGit())) return false;
		repoReady ??= (async () => {
			fs.mkdirSync(root, { recursive: true });
			if (fs.existsSync(path.join(root, ".git"))) return true;
			return (await run(["init", "-q", "-b", "main"])).ok;
		})();
		return repoReady;
	};

	const head = async (files: MemoryFiles) => {
		if (options.git !== false && fs.existsSync(path.join(root, ".git"))) {
			const found = await run(["rev-parse", "--verify", "-q", "HEAD"]);
			if (found.ok && found.stdout.trim()) return found.stdout.trim();
		}
		return `files-${createHash("sha1")
			.update(
				Object.entries(files)
					.sort(([a], [b]) => a.localeCompare(b))
					.map(([name, content]) => `${name}\0${content}`)
					.join("\u0001"),
			)
			.digest("hex")
			.slice(0, 16)}`;
	};

	const snapshot = async (): Promise<MemorySnapshot> => {
		const files = readFiles(root);
		return { head: await head(files), files };
	};

	const store: MemoryStore & {
		root: string;
		history(
			file: string,
			limit?: number,
		): Promise<
			(LocalMemoryCommit & { before: string | null; after: string | null })[]
		>;
		clear(): Promise<void>;
	} = {
		root,
		snapshot,
		async commit(base, changes, message): Promise<MemoryCommitOutcome> {
			const checked = changes.map((change) => ({
				...change,
				path: checkedPath(change.path),
			}));
			return withLock(root, async () => {
				for (const change of checked) {
					const target = path.join(root, change.path);
					if (!isInside(root, target)) throw new Error("Outside memory.");
					assertNoSymlink(root, target);
					if (change.content !== null && change.content.length > MAX_FILE_BYTES)
						throw new Error("That memory file is too large.");
				}
				// Another writer changed one of these files since the base: no merge.
				const stale = checked.some((change) => {
					const target = path.join(root, change.path);
					const current = fs.existsSync(target)
						? fs.readFileSync(target, "utf8")
						: undefined;
					return current !== base.files[change.path];
				});
				if (stale)
					return { ok: false, reason: "conflict", current: await snapshot() };
				fs.mkdirSync(root, { recursive: true });
				for (const change of checked as (MemoryChange & { path: string })[]) {
					const target = path.join(root, change.path);
					if (change.content === null) {
						fs.rmSync(target, { force: true });
						pruneEmpty(root, path.dirname(target));
						continue;
					}
					fs.mkdirSync(path.dirname(target), { recursive: true });
					assertNoSymlink(root, target);
					const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
					fs.writeFileSync(temporary, change.content, { mode: 0o600 });
					fs.renameSync(temporary, target);
				}
				let hash: string | null = null;
				if (await gitReady()) {
					const paths = checked.map((change) => change.path);
					// Named files only: whatever else sits in the folder is never staged.
					const added = await run(["add", "-A", "--", ...paths]);
					const committed =
						added.ok &&
						(
							await run([
								"commit",
								"-q",
								"--no-verify",
								"--no-gpg-sign",
								"-m",
								message,
								"--",
								...paths,
							])
						).ok;
					if (committed) {
						const found = await run(["rev-parse", "HEAD"]);
						hash = found.ok ? found.stdout.trim() : null;
					} else if (!added.ok)
						console.warn("Local memory could not stage its files in git.");
				}
				return { ok: true, hash };
			});
		},
		async history(file, limit = 20) {
			const name = checkedPath(file);
			if (!(await gitReady())) return [];
			const listed = await run([
				"log",
				"--format=%H%x1f%s%x1f%ct",
				"-n",
				String(Math.max(1, Math.min(limit, 100))),
				"--",
				name,
			]);
			if (!listed.ok) return [];
			const show = async (ref: string) => {
				const shown = await run(["show", `${ref}:${name}`]);
				return shown.ok ? shown.stdout : null;
			};
			const commits = listed.stdout
				.split("\n")
				.filter(Boolean)
				.map((line) => line.split("\u001f"));
			return Promise.all(
				commits.map(async ([hash, subject, time]) => ({
					hash,
					message: subject,
					committedAt: Number(time) * 1000,
					before: await show(`${hash}^`),
					after: await show(hash),
				})),
			);
		},
		async clear() {
			await withLock(root, async () => {
				repoReady = undefined;
				fs.rmSync(root, { recursive: true, force: true });
			});
		},
	};
	return store;
}

function pruneEmpty(root: string, directory: string) {
	let current = directory;
	while (isInside(root, current)) {
		try {
			fs.rmdirSync(current);
		} catch {
			return;
		}
		current = path.dirname(current);
	}
}

export type LocalMemoryFiles = ReturnType<typeof localMemoryFiles>;
