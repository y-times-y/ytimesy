import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HELPER_FORK_RELEASE_MINUTES } from "#/domain/subagent";
import { shareInstalledDependencies } from "./worktree-dependencies";

/**
 * A local chat's writer helpers' worktrees on this computer
 * (docs/local-execution.md, "Helpers"). The cloud never deletes them (its
 * machines refuse a computer's folder), so the computer does, as the cloud
 * does its own forks: HELPER_FORK_RELEASE_MINUTES after the writer's report
 * was handed to its lead. Only the worktree goes: the fork's branch, where
 * the export committed the writer's work, stays in the repository, so a
 * writer resumed later gets its worktree back as it was committed.
 *
 * What was reported is kept in a small registry in this computer's ytimesy
 * folder (one file per fork), so the sweep finds forks across app restarts.
 */

type ForkEntry = {
	readonly directory: string;
	/** The repository the worktree belongs to (where it is added back). */
	readonly repository: string;
	readonly branch: string;
	readonly reportedAt: number;
	readonly removedAt?: number;
};

const WORKTREES_FOLDER = ".ytimesy-worktrees";
const HELPER_BRANCH = "ytimesy/local-ytimesy-ag-";

export function helperForkRegistry(env: NodeJS.ProcessEnv = process.env) {
	return path.join(
		env.YTIMESY_STATE_DIR ?? path.join(env.HOME ?? os.homedir(), ".ytimesy"),
		"helper-forks",
	);
}

const entryFile = (directory: string, env?: NodeJS.ProcessEnv) =>
	path.join(
		helperForkRegistry(env),
		`${createHash("sha256").update(path.resolve(directory)).digest("hex").slice(0, 32)}.json`,
	);

const git = (cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv) =>
	execFileSync("git", [...args], {
		cwd,
		env: env ?? process.env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
		// Never wait on a stalled folder (a permission prompt) for a turn start.
		timeout: 30_000,
		killSignal: "SIGKILL",
	}).trim();

/** Only a helper's worktree, beside the repository, is ever removed or added back. */
function isHelperWorktree(entry: ForkEntry) {
	return (
		path.basename(path.dirname(entry.directory)) === WORKTREES_FOLDER &&
		entry.branch.startsWith(HELPER_BRANCH) &&
		!entry.branch.includes("..")
	);
}

function readEntry(file: string): ForkEntry | null {
	try {
		const entry = JSON.parse(fs.readFileSync(file, "utf8")) as ForkEntry;
		return typeof entry.directory === "string" &&
			typeof entry.repository === "string" &&
			typeof entry.branch === "string" &&
			typeof entry.reportedAt === "number"
			? entry
			: null;
	} catch {
		return null;
	}
}

function writeEntry(entry: ForkEntry, env?: NodeJS.ProcessEnv) {
	fs.mkdirSync(helperForkRegistry(env), { recursive: true });
	const file = entryFile(entry.directory, env);
	fs.writeFileSync(`${file}.tmp`, JSON.stringify(entry));
	fs.renameSync(`${file}.tmp`, file);
}

/** A writer's report reached its lead: its worktree may go after the grace period. */
export function noteHelperForkReported(
	directory: string,
	env?: NodeJS.ProcessEnv,
	now = Date.now(),
) {
	const resolved = path.resolve(directory);
	const branch = git(resolved, ["symbolic-ref", "--short", "HEAD"], env);
	const common = path.resolve(
		resolved,
		git(resolved, ["rev-parse", "--git-common-dir"], env),
	);
	const entry: ForkEntry = {
		directory: resolved,
		repository: path.dirname(common),
		branch,
		reportedAt: now,
	};
	if (!isHelperWorktree(entry)) return false;
	writeEntry(entry, env);
	return true;
}

/**
 * A writer's turn starts in its fork: it is in use again (no sweep), and a
 * worktree the sweep removed is added back from the fork's branch. Returns
 * whether the worktree is there.
 */
export function takeHelperFork(directory: string, env?: NodeJS.ProcessEnv) {
	const resolved = path.resolve(directory);
	const file = entryFile(resolved, env);
	const entry = readEntry(file);
	if (!fs.existsSync(resolved) && entry && isHelperWorktree(entry)) {
		// A stale registration of the removed worktree goes first.
		git(entry.repository, ["worktree", "prune"], env);
		git(
			entry.repository,
			["worktree", "add", "-q", resolved, entry.branch],
			env,
		);
		shareInstalledDependencies(entry.repository, resolved, env);
	}
	fs.rmSync(file, { force: true });
	return fs.existsSync(resolved);
}

/**
 * Removes the worktrees of writers reported at least `graceMs` ago (their
 * branches stay). Call it when no turn runs here: a turn that starts later
 * adds its worktree back (takeHelperFork). Returns the folders removed.
 */
export function sweepHelperForks(
	options: {
		readonly env?: NodeJS.ProcessEnv;
		readonly now?: number;
		readonly graceMs?: number;
	} = {},
) {
	const now = options.now ?? Date.now();
	const graceMs = options.graceMs ?? HELPER_FORK_RELEASE_MINUTES * 60_000;
	const registry = helperForkRegistry(options.env);
	const removed: string[] = [];
	let files: string[];
	try {
		files = fs.readdirSync(registry).filter((name) => name.endsWith(".json"));
	} catch {
		return removed;
	}
	for (const name of files) {
		const entry = readEntry(path.join(registry, name));
		if (!entry || entry.removedAt || !isHelperWorktree(entry)) continue;
		if (now - entry.reportedAt < graceMs) continue;
		try {
			if (fs.existsSync(entry.directory)) {
				// The fork's own branch only: a worktree on another branch is not ours.
				const current = git(
					entry.directory,
					["symbolic-ref", "--short", "HEAD"],
					options.env,
				);
				if (current !== entry.branch) continue;
				git(
					entry.repository,
					["worktree", "remove", "--force", entry.directory],
					options.env,
				);
				removed.push(entry.directory);
			}
			// Kept (marked removed) so a resumed writer can be added back.
			writeEntry({ ...entry, removedAt: now }, options.env);
		} catch (cause) {
			console.warn("A helper's worktree could not be removed yet.", {
				message: cause instanceof Error ? cause.message.slice(0, 200) : "",
			});
		}
	}
	return removed;
}
