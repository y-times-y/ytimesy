/**
 * What keeps the built-in browser's pages away from the app. They load
 * arbitrary sites (for the user and for the coding agent), so each page gets
 * its own session partition, no preload, no Node, no bridge, no permissions,
 * no downloads, and every request is sorted by the address policy
 * (src/domain/browser-url-policy.ts). Pure decisions live here, so the
 * lint and unit tests can pin them; electron-host.ts applies them.
 */
import {
	type HostClass,
	classifyAddress,
	classifyHost,
	strictest,
} from "../../../../src/domain/browser-url-policy.ts";
import { appOriginFrom } from "../navigation.ts";

/** Its own cookies and storage: sign-ins persist, and never mix with the app's. */
export const BROWSER_PARTITION = "persist:ytimesy-browser";

/**
 * The page's web preferences. No `preload` key, ever: the desktop bridge is
 * exposed only by the app's own preload (preload.ts), which these pages never
 * run. browser-security-lint.test.ts and desktop-bridge-exposure.test.ts pin it.
 */
export function browserWebPreferences() {
	return {
		partition: BROWSER_PARTITION,
		sandbox: true,
		contextIsolation: true,
		nodeIntegration: false,
		nodeIntegrationInSubFrames: false,
		nodeIntegrationInWorker: false,
		webSecurity: true,
		allowRunningInsecureContent: false,
		webviewTag: false,
		spellcheck: false,
		safeDialogs: true,
		// The agent screenshots a page that no one is looking at.
		backgroundThrottling: false,
	} as const;
}

/** Nothing is granted to a page (camera, microphone, location, notifications, clipboard read, USB, ...). */
export function browserPermissionGranted(_permission: string) {
	return false;
}

/** A main-frame navigation target: the app's own origin never loads here (it would be an app page without the app's isolation). */
export function navigationBlockedAsApp(url: string, appOrigin: string) {
	return appOriginFrom(url) === appOrigin;
}

const WEB_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);
const INLINE_SCHEMES = new Set(["data:", "blob:", "about:"]);

export type RequestVerdict = "allow" | "cancel";

/**
 * Whether one request of a page may leave, before DNS. `resolved` are the
 * addresses its host name resolved to (a public name that points inside is
 * sorted by where it points). A page on the public web may not reach this
 * computer or the private network (a site probing localhost dev servers); a
 * page on this computer or a private host may reach this computer and the
 * private hosts the user approved.
 */
export function requestVerdict(input: {
	url: string;
	/** The top-level page the request belongs to, "" when it is itself the navigation. */
	pageUrl: string;
	approved: ReadonlySet<string>;
	resolved?: readonly string[];
	isMainFrame: boolean;
}): RequestVerdict {
	let target: URL;
	try {
		target = new URL(input.url);
	} catch {
		return "cancel";
	}
	if (INLINE_SCHEMES.has(target.protocol)) return "allow";
	if (!WEB_SCHEMES.has(target.protocol)) return "cancel";
	if (target.username || target.password) return "cancel";
	const host = target.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	let kind: HostClass = classifyHost(host);
	for (const address of input.resolved ?? [])
		kind = strictest(kind, classifyAddress(address));
	if (kind === "blocked") return "cancel";
	if (kind === "public") return "allow";
	// This computer or the private network.
	if (input.isMainFrame) return "allow"; // the navigation was sorted (and asked about) already
	let page: HostClass = "public";
	try {
		page = classifyHost(new URL(input.pageUrl).hostname);
	} catch {
		// No page yet: treat as the public web.
	}
	if (page === "public") return "cancel";
	if (kind === "private" && !input.approved.has(host)) return "cancel";
	return "allow";
}
