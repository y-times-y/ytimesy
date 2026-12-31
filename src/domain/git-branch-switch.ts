import { clearStaleGitIndexLock } from "./git-stale-lock";
import { posixShellQuoted as quote } from "./posix-command";

/**
 * The files of a checkout as a new chat found them: what its project's setup
 * left untracked is in this tree, so a turn's commit can tell it from the
 * chat's own work (UNSTAGE_SETUP_FILES in repository-setup.ts).
 */
export const SETUP_FILES_REF = "refs/ytimesy/setup";

/**
 * Lists the changes a switch to `branch` must not carry along. A branch made
 * by the switch is a new chat's: its checkout may hold files setup left
 * untracked, which stay as they are (Git itself refuses to overwrite one).
 * On a branch that exists they may be the chat's own work, so they count.
 */
export function changesBlockingSwitch(directory: string, branch: string) {
	const git = `git -C ${quote(directory)}`;
	return `if ${git} show-ref --verify --quiet ${quote(`refs/heads/${branch}`)}; then ${git} status --porcelain; else ${git} status --porcelain --untracked-files=no; fi`;
}

/** Records the untracked files a new chat starts with; a failure only loses the distinction. */
function rememberSetupFiles(directory: string) {
	const git = `git -C ${quote(directory)}`;
	return `if [ -n "$(${git} ls-files --others --exclude-standard | head -n 1)" ]; then (
    set -e
    temporary=$(mktemp -d)
    trap 'rm -rf "$temporary"' EXIT
    cp "$(${git} rev-parse --absolute-git-dir)/index" "$temporary/index"
    export GIT_INDEX_FILE="$temporary/index"
    ${git} add -A
    ${git} update-ref ${SETUP_FILES_REF} "$(${git} write-tree)"
  ) || true; fi`;
}

/** Preserve local branch histories; never carry dirty edits into a different branch. */
export function switchBrokeredBranchCommand(
	directory: string,
	branch: string,
	/** Where a new local branch starts (a pinned revision); the fetched head by default. */
	start = "FETCH_HEAD",
) {
	const dest = quote(directory);
	const target = quote(branch);
	return `${clearStaleGitIndexLock(directory)}
test -z "$(${changesBlockingSwitch(directory, branch)})" || { echo 'Commit or stash uncommitted changes before switching branches.' >&2; exit 1; }
if git -C ${dest} show-ref --verify --quiet ${quote(`refs/heads/${branch}`)}; then
  git -C ${dest} -c core.hooksPath=/dev/null checkout ${target}
else
  ${rememberSetupFiles(directory)}
  git -C ${dest} -c core.hooksPath=/dev/null checkout -b ${target} ${start}
fi`;
}

/**
 * Runs after a fetch by URL left the remote branch in FETCH_HEAD: checks out
 * the chat's branch and records where the remote branch and the chat's base
 * now stand.
 */
export function fetchedBranchCommand(input: {
	directory: string;
	/** The remote branch that was fetched. */
	branch: string;
	/** The branch the chat works on. */
	workingBranch: string;
	mode: "clone" | "update" | "switch";
	originUrl: string;
	/**
	 * A commit on the fetched branch the checkout and its base must land on
	 * (resolved before the VM was ready, see api-turn-workspace.ts), instead
	 * of wherever the branch moved since. Missing from the fetch, it fails.
	 */
	pinnedRevision?: string;
}) {
	if (input.pinnedRevision && !/^[a-f0-9]{40,64}$/.test(input.pinnedRevision))
		throw new Error("Invalid pinned revision.");
	const dest = quote(input.directory);
	const git = `git -C ${dest}`;
	const start = input.pinnedRevision ?? "FETCH_HEAD";
	// A stale lock first, then the pinned commit's presence.
	const prelude = `${clearStaleGitIndexLock(input.directory)}\n${
		input.pinnedRevision
			? `${git} cat-file -e ${quote(`${input.pinnedRevision}^{commit}`)} || { echo 'The pinned commit is not in the fetched branch.' >&2; exit 1; }\n`
			: ""
	}`;
	const working = quote(input.workingBranch);
	const origin = quote(input.originUrl);
	// A fetch by URL moves no remote-tracking ref. The changes panel diffs
	// against the merge base with origin/<branch>, so a checkout restored from
	// an older snapshot counted every newer upstream commit as the chat's own.
	const tracking = `${git} update-ref ${quote(`refs/remotes/origin/${input.branch}`)} FETCH_HEAD`;
	if (input.mode === "clone")
		return `${prelude}${tracking}
${git} -c core.hooksPath=/dev/null checkout -b ${working} ${start}
${git} remote add origin ${origin}
${git} update-ref refs/ytimesy/base ${start}`;
	if (input.mode === "switch")
		return `${prelude}${tracking}
${switchBrokeredBranchCommand(input.directory, input.workingBranch, start)}
${git} update-ref refs/ytimesy/base ${start}`;
	// The chat's base moves with a fast-forward only while the checkout has
	// nothing of its own: its HEAD was its base and now is the fetched commit.
	return `${prelude}${tracking}
before=$(${git} rev-parse HEAD)
previous_base=$(${git} rev-parse -q --verify refs/ytimesy/base || true)
${git} -c core.hooksPath=/dev/null merge --ff-only ${start}
${git} -c core.hooksPath=/dev/null checkout -B ${working}
if [ "$previous_base" = "$before" ] && [ "$(${git} rev-parse HEAD)" = "$(${git} rev-parse ${start})" ]; then
  ${git} update-ref refs/ytimesy/base ${start}
fi
${git} remote set-url origin ${origin} 2>/dev/null || ${git} remote add origin ${origin}`;
}

/**
 * Raised when a chat's checkout is on a different branch than the one on
 * record and has uncommitted work: switching would overwrite that work.
 */
export const DIRTY_BRANCH_SWITCH_MESSAGE =
	"Commit or stash this chat's uncommitted changes before switching branches.";

/** The fetched branch could not be checked out (its files or its branch were in the way). */
export const FETCHED_CHECKOUT_FAILED_MESSAGE =
	"Workspace Git could not check out the fetched branch.";
