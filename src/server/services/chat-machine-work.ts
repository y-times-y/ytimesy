import type { WorkspaceId } from "#/domain/ids";
import { posixShellQuoted } from "#/domain/posix-command";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * Counts what exists only in a machine's checkout: changed and new files of
 * every worktree, commits no remote holds and ytimesy did not publish, and
 * stashes. Any step that fails fails the script, and `done` closes the answer:
 * a check cut short is no check. Files git ignores are not counted (installed
 * dependencies and build output are there on every machine).
 */
const script = (directory: string) => `set -euo pipefail
cd ${posixShellQuoted(directory)}
[ "$(git rev-parse --show-prefix)" = "" ]
export GIT_OPTIONAL_LOCKS=0
changed=0; new=0; tips=(--branches HEAD)
trees=$(git worktree list --porcelain | sed -n 's/^worktree //p')
while IFS= read -r tree; do
 list=$(git -C "$tree" status --porcelain=v1 -z --no-renames --untracked-files=all | tr '\\n\\0' ' \\n')
 changed=$((changed + $(printf '%s\\n' "$list" | awk 'length($0) && !/^[?][?] /' | wc -l)))
 new=$((new + $(printf '%s\\n' "$list" | awk '/^[?][?] /' | wc -l)))
 tips+=("$(git -C "$tree" rev-parse HEAD)")
done <<< "$trees"
known=(--remotes)
for ref in refs/ytimesy/published refs/ytimesy/base; do
 if git rev-parse -q --verify "$ref" >/dev/null; then known+=("$ref"); fi
done
unpushed=$(git rev-list --count "\${tips[@]}" --not "\${known[@]}")
stashes=$(git stash list | wc -l)
echo "changed $((changed))"
echo "new $((new))"
echo "unpushed $((unpushed))"
echo "stashes $((stashes))"
echo done`;

const ANSWER =
	/^changed (\d+)\nnew (\d+)\nunpushed (\d+)\nstashes (\d+)\ndone\s*$/;

/**
 * What only this machine has, each named for the person. `checked` is false
 * when it could not be looked at: the caller then treats it as holding work.
 */
export async function machineWork(
	machines: Pick<WorkspaceMachines, "ensureRunning" | "exec">,
	id: WorkspaceId,
	directory: string,
): Promise<{ readonly checked: boolean; readonly found: readonly string[] }> {
	try {
		await machines.ensureRunning(id);
		const answer = await machines.exec(id, script(directory), 30_000);
		const counts = answer.exitCode === 0 ? ANSWER.exec(answer.stdout) : null;
		if (!counts) return { checked: false, found: [] };
		const [changed, fresh, unpushed, stashes] = counts.slice(1).map(Number) as [
			number,
			number,
			number,
			number,
		];
		const some = (count: number, one: string, many: string) =>
			count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
		return {
			checked: true,
			found: [
				...some(changed, "changed file", "changed files"),
				...some(fresh, "new file", "new files"),
				...some(
					unpushed,
					"commit that was not pushed",
					"commits that were not pushed",
				),
				...some(stashes, "stash", "stashes"),
			],
		};
	} catch {
		return { checked: false, found: [] };
	}
}
