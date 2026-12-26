import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { nextSuggestionsCookieOn } from "./domain/next-suggestion";
import { captureServerException } from "./server/adapters/analytics";
import { withWebRequestDevice } from "./server/adapters/caller-device";
import { registerAuthEmailBinding } from "./server/adapters/email";
import { registerMemoryRepos } from "./server/adapters/memory-repos";
import { withRequestMemo } from "./server/adapters/request-memo";
import { withSuggestionWish } from "./server/adapters/suggestion-wish";
import { handleDiagnosticsRequest } from "./server/diagnostics/diagnostics-routes";
import { registerServerDiagnostics } from "./server/diagnostics/server-report";
import { webDiagnosticsDeps } from "./server/diagnostics/web-diagnostics";
import { handleLiveProgressSocket } from "./server/sockets/live-progress-socket";
import { handleLocalLiveRead } from "./server/sockets/local-live-read";
import { handleUserHubSocket } from "./server/sockets/user-hub-socket";
import { handleWorkerSocket } from "./server/sockets/worker-sockets";
import { proxyAnalytics } from "./server/web/analytics-proxy";
import { blogFeed } from "./server/web/blog-feed";
import { canonicalOriginRedirect } from "./server/web/canonical-origin";
import { EARLY_HINT_LINKS } from "./server/web/early-hints";
import {
	isEc2PreviewRequest,
	serveLiveEc2Preview,
} from "./server/web/ec2-preview";
import type { WebWorkerEnvironment } from "./server/web/environment";
import { acceptingPage } from "./server/web/page-accept";
import { withWebRequestScope } from "./server/web/request-scope";
import { limitRequestBody } from "./server/web/request-size";
import { withSecurityHeaders } from "./server/web/security-headers";
import { serverFnOriginRejection } from "./server/web/server-fn-origin";
import { routeWithoutBindings } from "./server/web/unbound-routes";

type WorkerContext = { waitUntil(work: Promise<unknown>): void };

/**
 * On Cloudflare every request gets its own database scope. Without bindings
 * (the AWS origin, the local Node dev server) the routes that need none
 * answer first (unbound-routes.ts), then the TanStack handler.
 */
/**
 * Server errors go to PostHog error tracking: thrown errors, and 5xx
 * responses (server functions turn their errors into those). Only the method
 * and path are recorded, never the query or body.
 */
async function monitored(
	request: Request,
	handle: () => Response | Promise<Response>,
): Promise<Response> {
	const where = () => {
		const { pathname } = new URL(request.url);
		return { method: request.method, path: pathname.slice(0, 200) };
	};
	try {
		const response = await handle();
		if (response.status >= 500)
			void captureServerException(
				new Error(`HTTP ${response.status} from ${request.method} route`),
				{ source: "web", properties: { ...where(), status: response.status } },
			);
		return response;
	} catch (error) {
		void captureServerException(error, { source: "web", properties: where() });
		throw error;
	}
}

/** Pages answer with Link headers that Cloudflare turns into 103 Early Hints. */
function renderPage(request: Request) {
	// Which computer's app (if any) sent it: read where a turn is queued for
	// a computer ("Let my other devices start chats here", remote-starts.ts).
	// One request's repeated reads share one query (request-memo.ts).
	return withWebRequestDevice(request.headers, () =>
		withSuggestionWish(
			nextSuggestionsCookieOn(request.headers.get("cookie")),
			() =>
				withRequestMemo(() =>
					handler.fetch(acceptingPage(request), {
						responseLinkHeader: EARLY_HINT_LINKS,
					}),
				),
		),
	);
}

export default createServerEntry({
	async fetch(incoming, ...rest) {
		const [env, context] = rest as unknown as [
			WebWorkerEnvironment | undefined,
			WorkerContext | undefined,
		];
		// An EC2 workspace's preview is the user's app on its own host name: none
		// of the app's own origin rules, limits or headers below apply to it.
		if (isEc2PreviewRequest(incoming)) {
			const serve = () => serveLiveEc2Preview(incoming);
			return env?.HYPERDRIVE && context
				? withWebRequestScope(env, (work) => context.waitUntil(work), serve)
				: serve();
		}
		const redirect = canonicalOriginRedirect(incoming, process.env.APP_URL);
		if (redirect) return redirect;
		const feed = blogFeed(incoming);
		if (feed) return withSecurityHeaders(feed);
		const crossOrigin = serverFnOriginRejection(incoming, process.env.APP_URL);
		if (crossOrigin) return withSecurityHeaders(crossOrigin);
		const request = limitRequestBody(incoming);
		if (request instanceof Response) return withSecurityHeaders(request);
		// Browser analytics through our own origin (no database, no app render).
		const analytics = await proxyAnalytics(request);
		if (analytics) return analytics;
		if (!env?.HYPERDRIVE || !context)
			return withSecurityHeaders(
				await monitored(request, () =>
					routeWithoutBindings(request, renderPage),
				),
				request,
			);
		registerAuthEmailBinding(env.EMAIL);
		registerMemoryRepos(env.ARTIFACTS);
		// Crash and error diagnostics (docs/diagnostics.md): this Worker's own
		// errors go to the D1 table, and the ingest and admin routes answer here.
		const diagnostics = webDiagnosticsDeps(env, (work) =>
			context.waitUntil(work),
		);
		registerServerDiagnostics({ ...diagnostics, surface: "web-worker" });
		return withWebRequestScope(
			env,
			(work) => context.waitUntil(work),
			async () =>
				withSecurityHeaders(
					await monitored(
						request,
						async () =>
							(await handleDiagnosticsRequest(request, diagnostics)) ??
							(await handleLocalLiveRead(request)) ??
							(await handleWorkerSocket(request)) ??
							(await handleLiveProgressSocket(request)) ??
							(await handleUserHubSocket(request)) ??
							renderPage(request),
					),
					request,
				),
			`${request.method} ${new URL(request.url).pathname}`,
			request.headers.get("x-ytimesy-trace"),
		);
	},
});
