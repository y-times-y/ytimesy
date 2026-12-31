/**
 * GitHub is connected through ytimesy (the edge holds its credentials), so an
 * agent never needs a GitHub token, and a project secret for one would only
 * put a credential on the machine that must hold none. Requests and saves for
 * one are refused with this text instead of showing the user a card.
 */
export const GITHUB_CREDENTIAL_REFUSAL =
	"GitHub is connected and `gh` works without a token; push the branch; the platform opens the pull request at the end of the turn.";

/** On the person's own computer `gh` already has their login; only saving a token as a project secret is refused. */
export const GITHUB_CREDENTIAL_REFUSAL_COMPUTER =
	"A GitHub token is not saved as a project secret. `gh` on this computer uses the person's own login; if it is not logged in, tell them to run `gh auth login` in their terminal.";

export function githubCredentialRefusal(onComputer = false) {
	return onComputer
		? GITHUB_CREDENTIAL_REFUSAL_COMPUTER
		: GITHUB_CREDENTIAL_REFUSAL;
}

const GITHUB_TOKEN_NAME =
	/^(?:GH|GITHUB)(?:_[A-Z0-9]+)*_(?:TOKEN|PAT)$|^GITHUB_TOKEN$/i;
const GITHUB_CLI_LOGIN = /\bgh\s+auth\b/;

/** `GH_TOKEN`, `GITHUB_TOKEN`, `GITHUB_PAT` and the like. */
export function isGithubCredentialName(name: string) {
	return GITHUB_TOKEN_NAME.test(name.trim());
}

/** A command that prints or sets up the GitHub CLI's login (`gh auth token`). */
export function isGithubCliAuth(command: string) {
	return GITHUB_CLI_LOGIN.test(command);
}
