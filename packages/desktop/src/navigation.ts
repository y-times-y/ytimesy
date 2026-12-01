/**
 * Where a link may open. The window shows only ytimesy; sign-in and the
 * GitHub app's install pages stay in it, because their redirect must land
 * back in this window's cookies. Everything else opens in the user's browser.
 */

/**
 * On github.com only its sign-in, two-factor and app installation pages stay
 * in the window (installing the ytimesy app, linking an account); a
 * repository, pull request or any other GitHub page opens in the browser.
 * accounts.google.com is all sign-in.
 */
const GITHUB_SIGN_IN_PATHS = [
	/^\/login(\/|$)/,
	/^\/session(s)?(\/|$)/,
	/^\/apps\/[^/]+\/installations(\/|$)/,
	/^\/installations\//,
	/^\/settings\/installations(\/|$)/,
	/^\/organizations\/[^/]+\/settings\/installations(\/|$)/,
	/^\/settings\/connections\/applications\//,
	/^\/password_reset(\/|$)/,
];

/**
 * The origins a packaged app may show instead of ytimesy.com (`--app-url`):
 * ytimesy's own hosts, or a server on this computer. Anything else would get
 * the app's bridge.
 */
export function allowedAppOrigin(origin: string, packaged: boolean) {
	if (!packaged) return true;
	const url = new URL(origin);
	if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return true;
	return (
		url.protocol === "https:" &&
		(url.hostname === "ytimesy.com" || url.hostname.endsWith(".ytimesy.com"))
	);
}

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Whether a pairing's edge may run this computer's chats. The edge sends this
 * computer commands, so it is ytimesy's own host over https; a server on this
 * computer only when the app itself shows one (development and the harness),
 * never from a page of the real site (anything listening on a local port
 * would otherwise do).
 */
export function edgeAllowed(
	edgeOrigin: string,
	appOrigin: string,
	packaged: boolean,
) {
	let edge: URL;
	let app: URL;
	try {
		edge = new URL(edgeOrigin);
		app = new URL(appOrigin);
	} catch {
		return false;
	}
	if (
		edge.protocol === "https:" &&
		(edge.hostname === "ytimesy.com" || edge.hostname.endsWith(".ytimesy.com"))
	)
		return true;
	if (edge.protocol !== "http:" && edge.protocol !== "https:") return false;
	if (!LOOPBACK.includes(edge.hostname)) return false;
	return !packaged || LOOPBACK.includes(app.hostname);
}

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
	// blob: and data: pages report their creator's origin (blob:https://ytimesy.com/<id>
	// has origin https://ytimesy.com), so only http(s) can be an app page.
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		return url.protocol === "mailto:" ? "external" : "block";
	}
	if (url.origin === appOrigin) return "app";
	if (url.protocol === "mailto:") return "external";
	if (url.protocol !== "https:" && url.protocol !== "http:") return "block";
	if (url.protocol === "https:" && url.hostname === "accounts.google.com")
		return "sign-in";
	if (
		url.protocol === "https:" &&
		url.hostname === "github.com" &&
		GITHUB_SIGN_IN_PATHS.some((path) => path.test(url.pathname))
	)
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
	// Home and project pages only (never /api/… or sign-in pages).
	if (target.pathname !== "/" && !target.pathname.startsWith("/projects/"))
		return null;
	return target.origin === appOrigin ? target.toString() : null;
}
