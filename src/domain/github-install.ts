import { APP_GITHUB_CALLBACK } from "./github-connection-callback";

/**
 * Connecting GitHub takes two of GitHub's pages: linking the account, and
 * installing the ytimesy app on the repositories it may use. The person sees
 * one "Connect GitHub": whichever page is missing comes next by itself, and
 * the last one leads back to where they started.
 *
 * GitHub sends the browser to the app's Setup URL after an installation, with
 * `installation_id`, `setup_action` and the `state` the link carried. The
 * state only says where to go back to: nothing is connected by it.
 */
export type InstallFrom =
	/** The web app, or the Mac app's own window: this browser goes on. */
	| "web"
	/** The Mac app, which opened the person's browser. */
	| "desktop"
	/** The phone app, which opened a browser sheet. */
	| "app";

export const GITHUB_INSTALLED_PATH = "/api/github/installed";
/** For a browser that is not signed in: back to the app, never the front page. */
export const GITHUB_CONNECTED_PAGE = "/github-connected";
/** Takes the phone app back to its New project sheet. */
export const APP_INSTALLED_LINK = `${APP_GITHUB_CALLBACK}?installed=1`;
/** Takes the Mac app to its New project panel. */
export const DESKTOP_INSTALLED_LINK = "ytimesy://open/?addProject=1";

export function installAddress(installationUrl: string, from: InstallFrom) {
	const url = new URL(installationUrl);
	url.searchParams.set("state", from);
	return url.toString();
}

/** The browser comes from GitHub's installation page. */
export function isInstallReturn(query: URLSearchParams) {
	return query.has("installation_id") || query.has("setup_action");
}

export function installedAddress(query: URLSearchParams) {
	return `${GITHUB_INSTALLED_PATH}?${query}`;
}

/** Where the browser goes after an installation: an address, or a path of ours. */
export function afterInstall(state: string | null, signedIn: boolean) {
	if (state === "app") return APP_INSTALLED_LINK;
	if (state === "desktop") return `${GITHUB_CONNECTED_PAGE}?from=desktop`;
	return signedIn ? "/?addProject=1" : GITHUB_CONNECTED_PAGE;
}
