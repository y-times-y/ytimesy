import { DESKTOP_USER_AGENT_PRODUCT } from "../../domain/desktop-bridge";
import { BUILD_ID, BUILD_ID_HEADER } from "../../lib/build-id";

/**
 * The page policy. Plugins and a rewritten base URL are never needed (an
 * injected <object>, <embed> or <base> would be an XSS stepping stone). No
 * script policy yet: TanStack Start hydrates with inline scripts, and a
 * nonce policy on the page would also bind the canvas frame (a srcdoc frame
 * inherits it, verified in Chromium), so the canvas must first be served as
 * its own response. Framing stays same-origin for the Desktop viewer.
 * docs/research/desktop-xss-csp-review-2026-11-30.md has the rollout plan.
 */
const PAGE_POLICY = [
	"frame-ancestors 'self'",
	"object-src 'none'",
	"base-uri 'none'",
];

/** The desktop app also pins forms to the app: a form a script injects cannot post elsewhere. */
function contentSecurityPolicy(request?: Request) {
	const desktop = request?.headers
		.get("user-agent")
		?.includes(`${DESKTOP_USER_AGENT_PRODUCT}/`);
	return (desktop ? [...PAGE_POLICY, "form-action 'self'"] : PAGE_POLICY).join(
		"; ",
	);
}

/** Baseline browser protections for every web response. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"Strict-Transport-Security": "max-age=31536000; includeSubDomains",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "SAMEORIGIN",
	"Content-Security-Policy": contentSecurityPolicy(),
	"Referrer-Policy": "strict-origin-when-cross-origin",
	"Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
};

/** Pages reachable from the app but not for search engines (the page also says so in its own head). */
const NOINDEX_PATHS: ReadonlySet<string> = new Set(["/training"]);
/** A chat's own page is private; its address must not end up in search results. */
const NOINDEX_PREFIXES = ["/thread/"];

function isNoindexPath(pathname: string): boolean {
	return (
		NOINDEX_PATHS.has(pathname.replace(/\/+$/, "")) ||
		NOINDEX_PREFIXES.some((prefix) => pathname.startsWith(prefix))
	);
}

/**
 * Adds missing baseline headers; a route's own value wins. Upgrades pass
 * through. Every response also names the build that answered it
 * (BUILD_ID_HEADER), which the production deploy's smoke check reads. With
 * the request, a page that must stay out of search results also says so in
 * a header, which a crawler reads before it runs any script.
 */
export function withSecurityHeaders(
	response: Response,
	request?: Request,
): Response {
	if (response.status === 101 || response.webSocket) return response;
	const secured = new Response(response.body, response);
	for (const [name, value] of Object.entries(SECURITY_HEADERS))
		if (!secured.headers.has(name)) secured.headers.set(name, value);
	if (request && !response.headers.has("Content-Security-Policy"))
		secured.headers.set(
			"Content-Security-Policy",
			contentSecurityPolicy(request),
		);
	if (
		request &&
		isNoindexPath(new URL(request.url).pathname) &&
		!secured.headers.has("X-Robots-Tag")
	)
		secured.headers.set("X-Robots-Tag", "noindex");
	secured.headers.set(BUILD_ID_HEADER, BUILD_ID);
	return secured;
}
