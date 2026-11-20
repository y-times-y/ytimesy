/**
 * Where a link may open. The window shows only ytimesy; sign-in and the
 * GitHub app's install pages stay in it, because their redirect must land
 * back in this window's cookies. Everything else opens in the user's browser.
 */

/** Sign-in and GitHub app installation pages (exact hosts, https only). */
export const SIGN_IN_HOSTS: readonly string[] = [
	"github.com",
	"accounts.google.com",
];

export type Navigation =
	/** A ytimesy page: stays in the app. */
	| "app"
	/** A sign-in page that redirects back to ytimesy: stays in the window. */
	| "sign-in"
	/** Anything else on the web, or mail: the user's own browser or mail app. */
	| "external"
	/** Not something to open at all (file:, javascript:, unknown schemes). */
	| "block";

export function classifyNavigation(
	target: string,
	appOrigin: string,
): Navigation {
	let url: URL;
	try {
		url = new URL(target);
	} catch {
		return "block";
	}
	if (url.origin === appOrigin) return "app";
	if (url.protocol === "mailto:") return "external";
	if (url.protocol !== "https:" && url.protocol !== "http:") return "block";
	if (url.protocol === "https:" && SIGN_IN_HOSTS.includes(url.hostname))
		return "sign-in";
	return "external";
}

/** Where the app's pages come from, with any path dropped; null if unusable. */
export function appOriginFrom(value: string | undefined | null) {
	if (!value) return null;
	try {
		const url = new URL(value.trim());
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		// Plain http only for this machine (a local ytimesy server).
		if (
			url.protocol === "http:" &&
			!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
		)
			return null;
		return url.origin;
	} catch {
		return null;
	}
}

/**
 * The page a `ytimesy://` link opens: `ytimesy://open/?project=…&chat=…` and
 * `ytimesy://open/projects/…` map onto the app's own path; null otherwise.
 */
export function deepLinkTarget(link: string, appOrigin: string) {
	let url: URL;
	try {
		url = new URL(link);
	} catch {
		return null;
	}
	if (url.protocol !== "ytimesy:") return null;
	// `ytimesy://open/x` parses with host "open"; `ytimesy:open/x` without one.
	const rest =
		url.host === "open"
			? url.pathname
			: url.pathname.replace(/^\/*open(?=\/|$)/, "");
	const target = new URL(rest || "/", appOrigin);
	target.search = url.search;
	target.hash = url.hash;
	return target.origin === appOrigin ? target.toString() : null;
}
