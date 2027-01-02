import { SETUP_FILES_REF } from "#/domain/git-branch-switch";
import { clearStaleGitIndexLock } from "#/domain/git-stale-lock";
import { SECRET_COMMIT_GUARD } from "#/domain/project-secret";
import { checkoutFolder, type ProjectRepository } from "#/domain/projects";
import {
	commitCoAuthorTrailer,
	type PublicationAuthor,
} from "#/domain/publication";

/** A repository's checkout on a Freestyle machine, under the folder it was added with. */
export function repositoryDirectory(
	repository: Pick<ProjectRepository, "fullName" | "folder">,
) {
	if (!repository.fullName.split("/")[1])
		throw new Error("Repository name is missing.");
	return `/home/ubuntu/${checkoutFolder(repository)}`;
}

/** Directories of generated files, at the root or anywhere below it. */
const GENERATED_DIRECTORIES = [
	"__pycache__",
	"node_modules",
	".pytest_cache",
	".mypy_cache",
	".ruff_cache",
	".venv",
	"venv",
	".tox",
	".next",
	".turbo",
	"coverage",
];
const GENERATED_PATTERNS = [
	...GENERATED_DIRECTORIES.flatMap((name) => [`${name}/*`, `*/${name}/*`]),
	// A node_modules symlink (agents link one into git worktrees) is staged as
	// one entry named node_modules; committed, it replaced a real one.
	"node_modules",
	"*/node_modules",
	"*.egg-info/*",
	"*.pyc",
	"*.pyo",
	".DS_Store",
	"*/.DS_Store",
	".coverage",
	"*/.coverage",
];

/**
 * Unstages newly added generated files (caches, virtualenvs, build output)
 * so an automatic commit leaves them on disk but out of history. Files the
 * repository already tracks still commit when changed, moved or deleted.
 * Paths travel NUL-separated and literal, so spaces, newlines and glob
 * characters in names are safe.
 */
const UNSTAGE_GENERATED_FILES = `git diff --cached --name-only --diff-filter=A --find-renames -z | { while IFS= read -r -d '' path; do case "$path" in ${GENERATED_PATTERNS.join("|")}) printf '%s\\0' "$path";; esac; done; } | xargs -0 -r git --literal-pathspecs rm -q --cached --ignore-unmatch --`;

/**
 * Unstages files the project's setup left before the chat began, while they
 * are as setup left them: on disk, but not the chat's work to push. They are
 * the added files that do not differ from the recorded tree (listed once
 * here, where a differing one is listed three times). One the chat edited, or
 * committed itself, commits like any other. NUL and newline trade places so
 * `sort` and `uniq` see one path a line.
 */
const UNSTAGE_SETUP_FILES = `if git rev-parse -q --verify ${SETUP_FILES_REF} >/dev/null; then { git diff --cached --name-only --no-renames --diff-filter=A -z; for twice in 1 2; do git diff --cached --name-only --no-renames -z ${SETUP_FILES_REF}; done; } | tr '\\n\\0' '\\0\\n' | LC_ALL=C sort | LC_ALL=C uniq -u | tr '\\n\\0' '\\0\\n' | xargs -0 -r git --literal-pathspecs rm -q --cached --ignore-unmatch --; fi`;

/** Everything an automatic commit leaves out: generated files, and setup's own. */
export const UNSTAGE_NEW_GENERATED_FILES = `${UNSTAGE_GENERATED_FILES} && ${UNSTAGE_SETUP_FILES}`;

export function commitAllArgv(
	directory: string,
	message: string,
	author: PublicationAuthor,
	coAuthor?: PublicationAuthor | null,
	additionalCoAuthor?: PublicationAuthor | null,
	committer: PublicationAuthor = author,
) {
	const trailer = [coAuthor, additionalCoAuthor]
		.map((credit) =>
			credit
				? ` --trailer ${shellSingleQuote(commitCoAuthorTrailer(credit))}`
				: "",
		)
		.join("");
	const name = shellSingleQuote(author.name);
	const email = shellSingleQuote(author.email);
	const committerName = shellSingleQuote(committer.name);
	const committerEmail = shellSingleQuote(committer.email);
	const identity = `GIT_AUTHOR_NAME=${name} GIT_AUTHOR_EMAIL=${email} GIT_COMMITTER_NAME=${committerName} GIT_COMMITTER_EMAIL=${committerEmail}`;
	return [
		"bash",
		"-lc",
		[
			`cd ${shellSingleQuote(directory)}`,
			clearStaleGitIndexLock(directory),
			"git add -A",
			UNSTAGE_NEW_GENERATED_FILES,
			SECRET_COMMIT_GUARD,
			`if git diff --cached --quiet; then echo YTIMESY_NO_COMMIT; else ${identity} git -c user.name=${name} -c user.email=${email} commit -m ${shellSingleQuote(message)}${trailer}; fi`,
		].join(" && "),
	];
}

export function checkoutBranchArgv(directory: string, branch: string) {
	return [
		"bash",
		"-lc",
		`cd ${shellSingleQuote(directory)} && git checkout -B ${shellSingleQuote(branch)}`,
	];
}

export function installArgv(directory: string, lockfiles: string[]) {
	if (!lockfiles.includes("package.json")) {
		return ["bash", "-lc", `cd ${shellSingleQuote(directory)} && true`];
	}
	const command = lockfiles.includes("pnpm-lock.yaml")
		? "corepack pnpm install --frozen-lockfile"
		: lockfiles.includes("yarn.lock")
			? "corepack yarn install --frozen-lockfile"
			: lockfiles.includes("package-lock.json")
				? "npm ci"
				: "npm install";
	return [
		"bash",
		"-lc",
		`cd ${shellSingleQuote(directory)} && ${guestNodePath()} && ${command}`,
	];
}

export function guestNodePath() {
	return `for NVM_CANDIDATE in "\${NVM_DIR:-}" "$HOME/.nvm" /usr/local/nvm; do
  if [ -n "$NVM_CANDIDATE" ] && [ -s "$NVM_CANDIDATE/nvm.sh" ]; then
    export NVM_DIR="$NVM_CANDIDATE"
    . "$NVM_DIR/nvm.sh"
    break
  fi
done
mkdir -p "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$PATH"
if command -v corepack >/dev/null 2>&1; then
  corepack enable --install-directory "$HOME/.local/bin"
fi`;
}

export function listLockfilesArgv(directory: string) {
	return ["bash", "-lc", `ls -1 ${shellSingleQuote(directory)}`];
}

function shellSingleQuote(value: string) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
