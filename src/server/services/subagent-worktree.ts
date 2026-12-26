import { randomUUID } from "node:crypto";
import { OPEN_HEAVY_SLOTS } from "#/domain/heavy-jobs";
import type { WorkspaceId } from "#/domain/ids";
import { MANAGED_GIT_TRAILER } from "#/domain/managed-git-bot";
import { posixShellQuoted as quote } from "#/domain/posix-command";
import type { SubagentFork } from "#/domain/subagent";
import { repositoryLock } from "./repository-lock";
import { parseForkBase, transferWriterPatch } from "./subagent-writer";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * A writer subagent on its parent's machine (harness variant
 * helperMachine=worktree): its own git worktree and branch of the parent's
 * repository, outside the checkout, with the parent's uncommitted work as its
 * first commit. The parent's checkout, index and branch are never touched.
 * It returns its work as every writer does (subagent-writer.ts).
 */

const WORKTREES_FOLDER = "ytimesy-worktrees";
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const WORKTREE_PATH = new RegExp(
	`^/(?:[^/\\0]+/)*${WORKTREES_FOLDER}/(${UUID})/([^/\\0]+)$`,
);
const WORKTREE_BRANCH = new RegExp(`^ytimesy/helper-(${UUID})$`);

/**
 * A safety net only: free memory decides, and heavy commands take turns
 * (heavy-jobs.ts). Twelve editing at once is the most measured to stay quick.
 */
export const WORKTREE_WRITERS_PER_MACHINE = 12;
/** Memory that must be free for each writer about to start: a targeted test run is 0.4 GiB. */
const FREE_MIB_PER_WRITER = 512;

export type WriterWorktree = {
	readonly worktree: string;
	readonly branch: string;
	readonly base: string;
	readonly parentHead: string;
};

/**
 * One worktree change at a time in a repository: git reads every other
 * worktree's record while it adds, prunes or removes one, and fails on (or
 * prunes) a record half written.
 */
const WORKTREE_LOCK = repositoryLock("worktrees");

type Shell = Pick<WorkspaceMachines, "exec">;

/** Only `<home>/ytimesy-worktrees/<uuid>/<name>`: the one shape ever removed. */
export function isWriterWorktreePath(path: string) {
	return (
		!path.split("/").some((part) => part === "." || part === "..") &&
		WORKTREE_PATH.test(path)
	);
}

export const SHARED_MACHINE_PROBE =
	"grep -s '^MemAvailable:' /proc/meminfo || true";

export function parseSharedMachineProbe(stdout: string) {
	const kib = /^MemAvailable:\s+(\d+)\s+kB/m.exec(stdout)?.[1];
	return { freeMib: kib ? Math.floor(Number(kib) / 1024) : null };
}

/** Why another writer needs its own machine, or null when it may share. */
export function sharedMachineRefusal(input: {
	/** Null when the machine does not say: not a reason to refuse. */
	readonly freeMib: number | null;
	/** Writers already working in worktrees on it. */
	readonly writers: number;
	/** Others starting there now, whose memory is not in use yet. */
	readonly starting: number;
}): "cap" | "memory" | null {
	if (input.writers + input.starting >= WORKTREE_WRITERS_PER_MACHINE)
		return "cap";
	if (
		input.freeMib !== null &&
		input.freeMib < FREE_MIB_PER_WRITER * (input.starting + 1)
	)
		return "memory";
	return null;
}

/** Shell variables and checks both a new and a returning worktree start with. */
function prelude(cwd: string) {
	return [
		"set -e",
		`cd ${quote(cwd)}`,
		'refuse() { echo "ytimesy-refused:$1"; exit 0; }',
		"top=$(git rev-parse --show-toplevel)",
		'[ "$top" = "$(pwd -P)" ] || refuse subfolder',
		"common=$(git rev-parse --path-format=absolute --git-common-dir)",
	];
}

/**
 * Makes `$dir` on `$branch` from the parent's working tree. A temporary index
 * takes the snapshot, so the parent may keep working (its index is neither
 * locked nor changed); no hook of the repository runs.
 */
const CREATE = [
	"parent_head=$(git rev-parse HEAD)",
	"index=$(mktemp)",
	'cp "$(git rev-parse --git-path index)" "$index"',
	'tree=$(export GIT_INDEX_FILE="$index"; git add -A && git write-tree)',
	'rm -f "$index" "$index.lock"',
	`base=$(git commit-tree "$tree" -p "$parent_head" -m "ytimesy fork base" -m ${quote(MANAGED_GIT_TRAILER)})`,
	OPEN_HEAVY_SLOTS,
	...WORKTREE_LOCK.take,
	"git worktree prune",
	'mkdir -p "$(dirname "$dir")"',
	// A reader started by this writer reaches it by path, whatever the umask.
	'chmod 755 "$(dirname "$(dirname "$dir")")" "$(dirname "$dir")"',
	'git -c core.hooksPath=/dev/null worktree add -q -B "$branch" "$dir" "$base" >&2',
	...WORKTREE_LOCK.release,
];

/**
 * What git leaves out of a worktree but the project needs to run: ignored
 * dotenv files are copied, and installed packages are copied as hard links
 * when the lockfiles match. Links to the parent's folder would not do: a
 * workspace package would resolve to the parent's sources, and an install in
 * the worktree would rewrite the parent's packages. Never fatal.
 */
const DEPENDENCIES = [
	"(",
	"set +e",
	'cd "$top" || exit 0',
	"find . -maxdepth 4 \\( -name node_modules -o -name .git \\) -prune -o -type f -name '.env*' -print | while IFS= read -r file; do",
	'  [ -e "$dir/$file" ] || [ ! -d "$dir/$(dirname "$file")" ] || { git check-ignore -q -- "$file" && cp -p "$file" "$dir/$file"; }',
	"done",
	"find . -maxdepth 4 -name .git -prune -o -type d -name node_modules -prune -print | while IFS= read -r modules; do",
	'  package=$(dirname "$modules")',
	'  [ -d "$dir/$package" ] && [ ! -e "$dir/$modules" ] && git check-ignore -q -- "$modules" || continue',
	"  same=1",
	"  for lock in pnpm-lock.yaml package-lock.json yarn.lock bun.lockb bun.lock npm-shrinkwrap.json; do",
	'    for at in . "$package"; do',
	'      [ ! -e "$at/$lock" ] || cmp -s "$at/$lock" "$dir/$at/$lock" || same=0',
	"    done",
	"  done",
	'  [ "$same" = 1 ] || continue',
	// Beside the worktree until complete, so a cut-off copy never looks installed.
	'  partial="$(dirname "$dir")/partial"',
	'  if cp -al "$modules" "$partial"; then',
	// Caches are rewritten in place: a hard link would share them.
	'    rm -rf "$partial/.cache" "$partial/.vite" "$partial/.vitest"',
	'    mv "$partial" "$dir/$modules"',
	'  else rm -rf "$partial"; fi',
	"done",
	") >&2",
];

const REPORT = [
	'echo "ytimesy-worktree:$dir"',
	'echo "$parent_head $base"',
].join("\n");

function parseWorktree(stdout: string, branch: string): WriterWorktree {
	const worktree = /^ytimesy-worktree:(.+)$/m.exec(stdout)?.[1] ?? "";
	if (!isWriterWorktreePath(worktree))
		throw new Error("The helper's worktree could not be recorded.");
	return { worktree, branch, ...parseForkBase(stdout) };
}

/**
 * A new writer's worktree beside `cwd`'s repository, or why this repository
 * needs a separate machine: a worktree holds neither submodules nor the
 * project's other repositories.
 */
export async function addWriterWorktree(input: {
	readonly machines: Shell;
	readonly vm: WorkspaceId;
	/** The parent's own checkout (itself a worktree for a nested writer). */
	readonly cwd: string;
}): Promise<WriterWorktree | { readonly refused: string }> {
	const id = randomUUID();
	const branch = `ytimesy/helper-${id}`;
	const result = await input.machines.exec(
		input.vm,
		[
			...prelude(input.cwd),
			"[ ! -e .gitmodules ] || refuse submodules",
			"git var GIT_AUTHOR_IDENT >/dev/null 2>&1 && git var GIT_COMMITTER_IDENT >/dev/null 2>&1 || refuse identity",
			'for other in "$HOME"/*/ "$(dirname "$top")"/*/; do',
			'  [ -e "$other.git" ] || continue',
			// The chat's memory is a repository of the runtime's own.
			'  [ "$other" != "$HOME/memory/" ] || continue',
			'  [ "$(git -C "$other" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" = "$common" ] || refuse several-repositories',
			"done",
			`home=$(cd "$HOME" && pwd -P)`,
			`dir="$home/${WORKTREES_FOLDER}/${id}/$(basename "$top")"`,
			`branch=${quote(branch)}`,
			...CREATE,
			...DEPENDENCIES,
			REPORT,
		].join("\n"),
		90_000,
	);
	if (result.exitCode !== 0)
		throw new Error(
			`The helper's worktree could not be made: ${result.stderr.slice(-400)}`,
		);
	const refused = /^ytimesy-refused:([a-z-]+)$/m.exec(result.stdout)?.[1];
	return refused ? { refused } : parseWorktree(result.stdout, branch);
}

/**
 * A writer's turn starts: null when its worktree is there. One removed after
 * its report comes back at the same path. When the parent has applied its
 * patch (or there is nothing to restore) it starts from the parent's checkout
 * as it is now; otherwise from its own work, as it was committed.
 */
export async function ensureWriterWorktree(input: {
	readonly machines: Shell;
	readonly vm: WorkspaceId;
	readonly cwd: string;
	readonly record: Pick<
		SubagentFork,
		"worktree" | "branch" | "base" | "parentHead" | "patch"
	>;
}): Promise<WriterWorktree | null> {
	const { worktree = "", branch = "", base, parentHead, patch } = input.record;
	if (!isWriterWorktreePath(worktree) || !WORKTREE_BRANCH.test(branch))
		throw new Error("The helper's worktree is not recorded correctly.");
	const restore =
		patch && base && parentHead
			? [
					`if git show-ref -q --verify "refs/heads/$branch" && ! git apply -R --check ${quote(patch.path)} 2>/dev/null; then`,
					...WORKTREE_LOCK.take,
					"  git worktree prune",
					'  mkdir -p "$(dirname "$dir")"',
					'  git -c core.hooksPath=/dev/null worktree add -q "$dir" "$branch" >&2',
					...WORKTREE_LOCK.release,
					`  parent_head=${quote(parentHead)}`,
					`  base=${quote(base)}`,
					"else",
				]
			: ["if true; then"];
	const result = await input.machines.exec(
		input.vm,
		[
			`dir=${quote(worktree)}`,
			`branch=${quote(branch)}`,
			'if [ -e "$dir/.git" ]; then echo ytimesy-kept; exit 0; fi',
			...prelude(input.cwd),
			...restore,
			...CREATE,
			"fi",
			...DEPENDENCIES,
			REPORT,
		].join("\n"),
		90_000,
	);
	if (result.exitCode !== 0)
		throw new Error(
			`The helper's worktree could not be restored: ${result.stderr.slice(-400)}`,
		);
	return /^ytimesy-kept$/m.test(result.stdout)
		? null
		: parseWorktree(result.stdout, branch);
}

/**
 * Removes one writer's worktree once its work is captured, after stopping
 * what it left running there (a separate machine would have taken those
 * processes with it). Its branch stays when it holds reported work, for a
 * resume. False when nothing was removed.
 */
export async function removeWriterWorktree(input: {
	readonly machines: Shell;
	readonly vm: WorkspaceId;
	readonly worktree: string;
	readonly branch: string;
	readonly keepBranch: boolean;
}): Promise<boolean> {
	const { worktree, branch } = input;
	const id = isWriterWorktreePath(worktree)
		? WORKTREE_PATH.exec(worktree)?.[1]
		: undefined;
	if (!id || WORKTREE_BRANCH.exec(branch)?.[1] !== id) return false;
	const result = await input.machines.exec(
		input.vm,
		[
			`dir=${quote(worktree)}`,
			'common=$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir) && cd "$common" || exit 1',
			"stop_inside() {",
			"  for process in /proc/[0-9]*; do",
			'    case "$(readlink "$process/cwd" 2>/dev/null)" in',
			'      "$dir"|"$dir"/*) kill "$1" "$(basename "$process")" 2>/dev/null; found=1 ;;',
			"    esac",
			"  done",
			"}",
			"found=0; stop_inside -TERM",
			'[ "$found" = 0 ] || { sleep 1; stop_inside -KILL; }',
			...WORKTREE_LOCK.take,
			'git worktree remove --force "$dir" || exit 1',
			...WORKTREE_LOCK.release,
			// Only when empty.
			'rmdir "$(dirname "$dir")" 2>/dev/null',
			input.keepBranch ? "true" : `git branch -q -D ${quote(branch)}`,
		].join("\n"),
		60_000,
	);
	return result.exitCode === 0;
}

/** How long a stopped writer's folder is left as it is, for a message that resumes it. */
export const STOPPED_WORKTREE_MINUTES = 10;

/**
 * A stopped writer reports nothing, so nothing removed its worktree. Its
 * unfinished work is saved as a report saves it (patch, git ref, its branch)
 * and only then is the folder removed; a message brings it back
 * (ensureWriterWorktree). Left alone when it is live again by then, when
 * anything could not be saved, and when it is already gone.
 */
export async function releaseStoppedWriter(input: {
	readonly machines: WorkspaceMachines;
	readonly vm: WorkspaceId;
	readonly label: string;
	readonly fork: SubagentFork;
	/** The parent's own checkout. */
	readonly parentCwd: string;
	readonly save: (fields: Partial<SubagentFork>) => Promise<unknown>;
	/** Read again just before the removal. */
	readonly stillStopped: () => Promise<boolean>;
}): Promise<boolean> {
	const { machines, vm, fork } = input;
	const { worktree, branch, base, parentHead } = fork;
	if (!worktree || !branch || !base || !parentHead) return false;
	if (!isWriterWorktreePath(worktree)) return false;
	const there = await machines.exec(
		vm,
		`[ -e ${quote(worktree)}/.git ]`,
		15_000,
	);
	if (there.exitCode !== 0 || !(await input.stillStopped())) return false;
	const patch = await transferWriterPatch({
		machines,
		forkVm: vm,
		parentVm: vm,
		label: input.label,
		base,
		parentHead,
		forkCwd: worktree,
		parentCwd: input.parentCwd,
	});
	await input.save({ patch, patchError: null });
	if (!(await input.stillStopped())) return false;
	return removeWriterWorktree({
		machines,
		vm,
		worktree,
		branch,
		keepBranch: !!patch,
	});
}
