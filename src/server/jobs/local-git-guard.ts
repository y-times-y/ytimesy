import fs from "node:fs";
import path from "node:path";

/**
 * Push approval in a local chat (docs/local-execution.md). On a cloud VM a
 * git proxy refuses the agent's push to the default branch; on the user's
 * computer the agent's git is the user's own, so the guard is a git hook:
 * the agent's commands (and only they) run git with core.hooksPath set to
 * these hooks, through GIT_CONFIG_* variables.
 *
 * - pre-push refuses a push to the remote's default branch (unless the
 *   project allows it: YTIMESY_ALLOW_DEFAULT_PUSH=1), records it in the
 *   chat worktree's git directory for request_push_approval, and says so in
 *   the proxy's words; any other push goes on to the repository's own hook.
 * - Every other hook runs the repository's own one, where git itself would
 *   look (a configured core.hooksPath such as husky's, else .git/hooks), so
 *   the user's hooks behave as without ytimesy.
 *
 * A guardrail on the user's own machine, not a boundary: a push the user's
 * Push button approves runs outside the agent's commands, without it.
 */

/** Where pre-push leaves a refused push, in the worktree's own git dir. */
export const REFUSED_PUSH_FILE = "ytimesy-refused-push.json";

const ORIGINAL_HOOKS = `
def original_hooks_dir():
    import subprocess, os
    listed = subprocess.run(
        ['git', 'config', '--show-origin', '--get-all', 'core.hooksPath'],
        capture_output=True, text=True,
    ).stdout.splitlines()
    # The value ytimesy sets comes from the environment ("command line:").
    own = [line.split('\\t', 1)[1] for line in listed
           if '\\t' in line and not line.startswith('command line:')]
    if own:
        configured = os.path.expanduser(own[-1])
        if os.path.isabs(configured):
            return configured
        top = subprocess.run(['git', 'rev-parse', '--show-toplevel'],
                             capture_output=True, text=True).stdout.strip()
        return os.path.join(top or '.', configured)
    common = subprocess.run(['git', 'rev-parse', '--git-common-dir'],
                            capture_output=True, text=True).stdout.strip()
    return os.path.join(common or '.git', 'hooks')
`;

/** Any hook but pre-push: the repository's own one, as git would run it. */
export const PASS_THROUGH_HOOK = `#!/usr/bin/env python3
# ytimesy (local chats): runs this repository's own hook unchanged.
import os, sys
${ORIGINAL_HOOKS}
name = os.path.basename(sys.argv[0])
hook = os.path.join(original_hooks_dir(), name)
if os.path.isfile(hook) and os.access(hook, os.X_OK):
    os.execv(hook, [hook] + sys.argv[1:])
sys.exit(0)
`;

export const PRE_PUSH_HOOK = `#!/usr/bin/env python3
# ytimesy (local chats): a push to the default branch waits for the user.
import json, os, re, subprocess, sys
${ORIGINAL_HOOKS}
remote = sys.argv[1] if len(sys.argv) > 1 else 'origin'
url = sys.argv[2] if len(sys.argv) > 2 else ''
updates = sys.stdin.read()

def git(*args):
    return subprocess.run(['git'] + list(args), capture_output=True, text=True).stdout.strip()

def default_branch():
    ref = git('symbolic-ref', '--quiet', 'refs/remotes/%s/HEAD' % remote)
    prefix = 'refs/remotes/%s/' % remote
    if ref.startswith(prefix):
        return ref[len(prefix):]
    listed = git('ls-remote', '--symref', url or remote, 'HEAD')
    match = re.search(r'^ref: refs/heads/(\\S+)\\tHEAD', listed, re.M)
    return match.group(1) if match else None

def run_own_hook():
    hook = os.path.join(original_hooks_dir(), 'pre-push')
    if os.path.isfile(hook) and os.access(hook, os.X_OK):
        sys.exit(subprocess.run([hook] + sys.argv[1:], input=updates, text=True).returncode)
    sys.exit(0)

if os.environ.get('YTIMESY_ALLOW_DEFAULT_PUSH') == '1':
    run_own_hook()
branch = default_branch()
protected = {branch} if branch else {'main', 'master'}
for line in updates.splitlines():
    parts = line.split()
    if len(parts) != 4:
        continue
    local_ref, local_sha, remote_ref, remote_sha = parts
    target = remote_ref[len('refs/heads/'):] if remote_ref.startswith('refs/heads/') else None
    if target not in protected:
        continue
    # The remote as configured (before any insteadOf rewriting) names the repository.
    configured = git('config', '--get', 'remote.%s.url' % remote) or url
    repo = re.search(r'github\\.com[:/]+([^/]+)/([^/]+?)(?:\\.git)?/?$', configured)
    owner, name = (repo.group(1), repo.group(2)) if repo else ('', '')
    record = {
        'owner': owner, 'name': name, 'branch': target,
        'oldId': remote_sha, 'newId': local_sha,
    }
    try:
        with open(os.path.join(git('rev-parse', '--git-dir'), '${REFUSED_PUSH_FILE}'), 'w') as out:
            json.dump(record, out)
    except OSError:
        pass
    where = '%s on %s/%s' % (target, owner, name) if owner else target
    print('Pushing to %s needs the user\\'s approval.' % where, file=sys.stderr)
    if owner and set(local_sha) != {'0'}:
        print('Call request_push_approval with repo "%s/%s", branch "%s" and a one-line summary; the user\\'s Push pushes this commit for you, so do not push it again.' % (owner, name, target), file=sys.stderr)
    print('Keep working on your own branch meanwhile.', file=sys.stderr)
    sys.exit(1)
run_own_hook()
`;

/** The client-side hooks git runs, each passed through (pre-push guarded). */
const HOOK_NAMES = [
	"applypatch-msg",
	"pre-applypatch",
	"post-applypatch",
	"pre-commit",
	"pre-merge-commit",
	"prepare-commit-msg",
	"commit-msg",
	"post-commit",
	"pre-rebase",
	"post-checkout",
	"post-merge",
	"pre-push",
	"pre-auto-gc",
	"post-rewrite",
	"post-index-change",
	"reference-transaction",
	"sendemail-validate",
	"fsmonitor-watchman",
] as const;

/**
 * Writes the hooks (when changed) and returns the variables that make the
 * agent's git use them, added after any GIT_CONFIG_* the user already has.
 */
export async function localGitGuard(
	directory: string,
	env: NodeJS.ProcessEnv,
): Promise<Record<string, string>> {
	await fs.promises.mkdir(directory, { recursive: true });
	for (const name of HOOK_NAMES) {
		const file = path.join(directory, name);
		const script = name === "pre-push" ? PRE_PUSH_HOOK : PASS_THROUGH_HOOK;
		const current = await fs.promises.readFile(file, "utf8").catch(() => "");
		if (current !== script)
			await fs.promises.writeFile(file, script, { mode: 0o755 });
		await fs.promises.chmod(file, 0o755);
	}
	const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10) || 0;
	return {
		GIT_CONFIG_COUNT: String(count + 1),
		[`GIT_CONFIG_KEY_${count}`]: "core.hooksPath",
		[`GIT_CONFIG_VALUE_${count}`]: directory,
	};
}
