import { useMutation } from "@tanstack/react-query";
import { installAddress } from "#/domain/github-install";
import type { RepositoryChoice } from "#/domain/projects";
import { requestJson } from "./api";

/** What `GET /api/github/repositories` answers. */
export type GithubRepositories = {
	readonly repositories: RepositoryChoice[];
	readonly installationUrl: string;
	/** False when GitHub would refuse: the app lacks the Administration permission. */
	readonly canCreateRepository?: boolean;
	/** False: the account is linked, but the app is installed nowhere yet. */
	readonly installed?: boolean;
};

/** Both of GitHub's steps are done: the account is linked and the app installed. */
export const githubReady = (data: GithubRepositories | undefined) =>
	data !== undefined && data.installed !== false;

/**
 * "Connect GitHub", whatever is missing: links the account, installs the app,
 * or both. GitHub's pages follow each other and come back to New project.
 */
export function useConnectGithub(data: GithubRepositories | undefined) {
	return useMutation({
		mutationFn: async () => {
			if (data?.installed === false)
				return installAddress(data.installationUrl, "web");
			return (await requestJson<{ url: string }>("/api/github/connect", {}))
				.url;
		},
		onSuccess: (url) => window.location.assign(url),
	});
}
