import { Effect } from "effect";
import { readGitHubAppCredentials } from "./credentials";
import { githubApp } from "./octokit-app";

/** The webhook events GitHub sends ytimesy for an installation (the App's own settings decide). */
export async function installationEvents(installationId: number) {
	const credentials = await Effect.runPromise(readGitHubAppCredentials());
	const { data } = await githubApp(credentials).octokit.request(
		"GET /app/installations/{installation_id}",
		{ installation_id: installationId },
	);
	return data.events as string[];
}
