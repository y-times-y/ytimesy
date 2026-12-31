import { posixShellQuoted } from "#/domain/posix-command";
import type { PublicationAuthor } from "#/domain/publication";
import { keepDiskReserveShell } from "#/domain/workspace-disk";
import { setupManagedGitForQuotedDirectory } from "../managed-git-identity";

export const PROJECT_CWD_PATH = "/tmp/ytimesy-project-cwd";

/**
 * Finds the prepared checkout and, in the same round trip, its current
 * branch and the path note's contents, so reusing a checkout costs one
 * guest command instead of three. The machine's disk reserve is kept there too.
 */
export function reusePreparedCheckoutCommand(
	repoName: string,
	author?: PublicationAuthor | null,
) {
	return `${reuseCheckoutAtDestCommand(
		`HOME="\${HOME:-/home/ubuntu}"
DEST="$HOME/"${posixShellQuoted(repoName)}`,
		author,
	)}
${keepDiskReserveShell()}`;
}

/**
 * The same probe for a checkout its machine's provider made in a fixed
 * directory (an EC2 workspace host's /workspace): never looks under $HOME.
 */
export function reuseHostClonedCheckoutCommand(
	directory: string,
	author?: PublicationAuthor | null,
) {
	return reuseCheckoutAtDestCommand(
		`DEST=${posixShellQuoted(directory)}`,
		author,
	);
}

/** `destAssignment` sets DEST; the rest sets managed git up there and reports it. */
function reuseCheckoutAtDestCommand(
	destAssignment: string,
	author?: PublicationAuthor | null,
) {
	return `${destAssignment}
if [ -e "$DEST/.git" ]; then
  ${setupManagedGitForQuotedDirectory('"$DEST"', author)} || exit 1
  echo present
  echo "$DEST"
  printf 'branch:%s\\n' "$(git -C "$DEST" branch --show-current 2>/dev/null)"
  printf 'cwd:%s\\n' "$(cat ${posixShellQuoted(PROJECT_CWD_PATH)} 2>/dev/null)"
fi`;
}

export function preparedCheckoutPathFromReuse(stdout: string): string | null {
	return preparedCheckoutFromReuse(stdout)?.path ?? null;
}

/**
 * The reused checkout's path, with its branch and the path note as the
 * command saw them (undefined when its output did not say).
 */
export function preparedCheckoutFromReuse(stdout: string): {
	path: string;
	branch?: string;
	cwdNote?: string;
} | null {
	const lines = stdout.split(/\r?\n/);
	const index = lines.findIndex((line) => line.trim() === "present");
	if (index < 0) return null;
	const path = lines[index + 1]?.trim() ?? "";
	if (!path.startsWith("/")) return null;
	const field = (name: string) => {
		const line = lines
			.slice(index + 2)
			.find((candidate) => candidate.startsWith(`${name}:`));
		return line === undefined ? undefined : line.slice(name.length + 1).trim();
	};
	return { path, branch: field("branch"), cwdNote: field("cwd") };
}
