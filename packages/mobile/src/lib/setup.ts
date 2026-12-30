import {
	filterRepositories,
	scratchRepositoryName,
	singleRepositoryProject,
} from "#/domain/add-project";
import {
	APP_GITHUB_CALLBACK,
	type GithubConnectionFailureReason,
	githubConnectionFailureMessage,
	githubConnectionFailureReason,
	isAppGithubState,
} from "#/domain/github-connection-callback";
import type {
	Project as ListedProject,
	RepositoryChoice,
} from "#/domain/projects";
import type { Project } from "./chats";

export type { RepositoryChoice };

/** Setting up from the phone: what the screens decide, without the screens. */

const said = (reason: GithubConnectionFailureReason) =>
	new Error(githubConnectionFailureMessage(reason));

const parameter = (url: string, name: string) => {
	const found = new RegExp(`[?&]${name}=([^&#]*)`).exec(url)?.[1];
	return found === undefined
		? null
		: decodeURIComponent(found.replace(/\+/g, " "));
};

/** The state in GitHub's address; a server that cannot answer the app has none. */
export function askedState(url: string): string {
	const state = parameter(url, "state");
	if (!isAppGithubState(state))
		throw new Error("Connecting GitHub here is not available yet.");
	return state;
}

/** GitHub's code for the connection this app started; throws what went wrong. */
export function githubCode(url: string, state: string): string {
	if (!url.startsWith(`${APP_GITHUB_CALLBACK}?`)) throw said("failed");
	// Another connection's answer: a link someone else made, or an old one.
	if (parameter(url, "state") !== state) throw said("expired");
	const code = parameter(url, "code");
	if (!code)
		throw said(
			githubConnectionFailureReason(parameter(url, "error")) ?? "failed",
		);
	return code;
}

/** The repositories that are not a project of their own yet, by name. */
export function newRepositories(
	repositories: readonly RepositoryChoice[],
	projects: readonly Project[],
	query: string,
): RepositoryChoice[] {
	// The server lists whole projects; the phone's type names what it reads.
	const listed = projects as unknown as readonly ListedProject[];
	return filterRepositories(repositories, query)
		.filter(
			({ repositoryId }) => !singleRepositoryProject(listed, repositoryId),
		)
		.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/** "My new app" is "My-new-app" on GitHub; null while it is no name yet. */
export const repositoryName = (typed: string) =>
	scratchRepositoryName(typed.trim().replace(/\s+/g, "-"));

/** GitHub's own form with the name filled in, for when ytimesy may not create it. */
export const newRepositoryUrl = (name: string) =>
	`https://github.com/new?visibility=private&name=${encodeURIComponent(name)}`;

/** The repository made meanwhile under that name; null when ytimesy cannot see it. */
export function madeMeanwhile(
	before: readonly RepositoryChoice[],
	now: readonly RepositoryChoice[],
	name: string,
): RepositoryChoice | null {
	const known = new Set(before.map(({ repositoryId }) => repositoryId));
	const end = `/${name}`.toLowerCase();
	return (
		now.find(
			({ repositoryId, fullName }) =>
				!known.has(repositoryId) && fullName.toLowerCase().endsWith(end),
		) ?? null
	);
}
