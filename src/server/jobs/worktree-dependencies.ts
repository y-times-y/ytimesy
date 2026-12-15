import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Installed dependencies for a worktree made on this computer (a chat's
 * thread, a writer helper's fork): git leaves out what it ignores, so a new
 * worktree has no node_modules and the project's tests cannot run there
 * ("jest: command not found", exit 127). Each node_modules folder of the
 * checkout it was made from is linked into the same place in the new one
 * when that package's lockfile is the same in both (docs/local-helpers.md).
 * A lockfile that differs, or none, leaves the folder to the agent's own
 * install. Never fatal: a worktree without them still works.
 */

/** The lockfiles whose equality says the installed packages fit. */
const LOCKFILES = [
	"pnpm-lock.yaml",
	"package-lock.json",
	"yarn.lock",
	"bun.lockb",
	"bun.lock",
	"npm-shrinkwrap.json",
] as const;
/** How deep a workspace package's node_modules is looked for (packages/x, apps/x/y). */
const MAX_DEPTH = 3;
const SKIP = new Set([".git", "node_modules", ".ytimesy-worktrees"]);

/** The folders (relative, "" for the top) that hold a node_modules folder. */
function installedPackages(source: string) {
	const found: string[] = [];
	const walk = (relative: string, depth: number) => {
		const directory = path.join(source, relative);
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(directory, { withFileTypes: true });
		} catch {
			return;
		}
		if (
			entries.some(
				(entry) =>
					entry.name === "node_modules" &&
					(entry.isDirectory() || entry.isSymbolicLink()),
			)
		)
			found.push(relative);
		if (depth >= MAX_DEPTH) return;
		for (const entry of entries)
			if (
				entry.isDirectory() &&
				!SKIP.has(entry.name) &&
				!entry.name.startsWith(".")
			)
				walk(path.join(relative, entry.name), depth + 1);
	};
	walk("", 0);
	return found;
}

function read(file: string) {
	try {
		return fs.readFileSync(file);
	} catch {
		return null;
	}
}

/** The nearest lockfile at or above `relative` (a workspace's is at its root). */
function lockfileOf(root: string, relative: string) {
	for (let at = relative; ; at = path.dirname(at)) {
		const here = at === "." ? "" : at;
		for (const name of LOCKFILES) {
			const bytes = read(path.join(root, here, name));
			if (bytes) return { relative: path.join(here, name), bytes };
		}
		if (!here) return null;
	}
}

/** Whether git ignores this path in the worktree (as a file: a link is one). */
function ignored(worktree: string, relative: string, env?: NodeJS.ProcessEnv) {
	try {
		execFileSync("git", ["check-ignore", "-q", "--no-index", relative], {
			cwd: worktree,
			env: env ?? process.env,
			stdio: "ignore",
			timeout: 10_000,
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * Makes git ignore the links in every worktree of the repository: a
 * `node_modules/` rule matches folders only, not a link of that name. The
 * repository's own exclude file (never committed) gets the names.
 */
function excludeLinks(
	worktree: string,
	relatives: readonly string[],
	env?: NodeJS.ProcessEnv,
) {
	const missing = relatives.filter(
		(relative) => !ignored(worktree, relative, env),
	);
	if (!missing.length) return;
	const common = path.resolve(
		worktree,
		execFileSync("git", ["rev-parse", "--git-common-dir"], {
			cwd: worktree,
			env: env ?? process.env,
			encoding: "utf8",
			timeout: 10_000,
		}).trim(),
	);
	const file = path.join(common, "info", "exclude");
	const current = read(file)?.toString("utf8") ?? "";
	const lines = missing.map(
		(relative) => `/${relative.split(path.sep).join("/")}`,
	);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(
		file,
		`${current}${current && !current.endsWith("\n") ? "\n" : ""}# ytimesy: installed dependencies linked into worktrees\n${lines.join("\n")}\n`,
	);
}

/**
 * Links the source checkout's installed node_modules folders into a new
 * worktree where the lockfile matches. Returns the folders linked (relative).
 */
export function shareInstalledDependencies(
	source: string,
	worktree: string,
	env?: NodeJS.ProcessEnv,
): string[] {
	if (path.resolve(source) === path.resolve(worktree)) return [];
	const linked: string[] = [];
	try {
		for (const relative of installedPackages(source)) {
			const target = path.join(worktree, relative, "node_modules");
			// Something there already (an install of its own): left alone.
			if (fs.existsSync(target) || isLink(target)) continue;
			if (!fs.existsSync(path.join(worktree, relative))) continue;
			const theirs = lockfileOf(source, relative);
			const ours = lockfileOf(worktree, relative);
			if (
				!theirs ||
				!ours ||
				theirs.relative !== ours.relative ||
				!theirs.bytes.equals(ours.bytes)
			)
				continue;
			fs.symlinkSync(
				fs.realpathSync(path.join(source, relative, "node_modules")),
				target,
				"junction",
			);
			linked.push(path.join(relative, "node_modules"));
		}
		if (linked.length) excludeLinks(worktree, linked, env);
	} catch (cause) {
		console.warn("A worktree's dependencies could not be linked.", {
			message: cause instanceof Error ? cause.message.slice(0, 200) : "",
		});
	}
	return linked;
}

function isLink(file: string) {
	try {
		return fs.lstatSync(file).isSymbolicLink();
	} catch {
		return false;
	}
}
