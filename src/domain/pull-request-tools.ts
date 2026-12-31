/**
 * How an agent works with GitHub, in the few lines every route sends. The
 * chat's machine holds no GitHub token (docs/architecture.md): `git` and `gh`
 * there go through the edge, which adds the credential and decides
 * (machine-gh.ts, github-cli-policy.ts), so asking for a token is never
 * needed. There is deliberately no pull request tool (each tool definition
 * costs tokens on every turn): the end-of-turn handoff pushes and opens or
 * updates the draft pull request, and the pull request chip and the
 * transcript carry its link. pull-request-instructions.test.ts fails on text
 * that teaches asking for a token.
 */
export const PULL_REQUEST_INSTRUCTIONS =
	'GitHub is already connected: `gh` works for this project\'s pull requests, issues, checks and runs; never ask for a token. Push your branch; when your turn ends ytimesy opens or updates its draft pull request, so say "Pushed branch <name>; the pull request is opened automatically." and name a number or link only once you have seen it. To land on the default branch, use request_push_approval.';

/**
 * The same, as one line ahead of a resumed session's newest message: the
 * session keeps its earlier answers, and those may still claim there is no
 * GitHub access. `note` is the pull request ytimesy already opened, if any.
 */
export const PULL_REQUEST_REMINDER = (note?: string, onComputer = false) =>
	onComputer
		? ""
		: `[ytimesy: GitHub is connected; \`gh\` works, no token needed. Push; the pull request opens automatically.${note ? ` ${note}` : ""}]`;

/**
 * A chat on the person's own computer gets no pull request text at all: `gh`
 * and git run with their own GitHub login, as in any terminal, and ytimesy
 * only commits such a turn locally (it opens no pull request for it).
 */
export function pullRequestInstructions(onComputer = false) {
	return onComputer ? "" : PULL_REQUEST_INSTRUCTIONS;
}
