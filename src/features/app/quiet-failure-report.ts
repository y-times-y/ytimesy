import { desktopBridge } from "#/domain/desktop-bridge";
import {
	type QuietFailureInput,
	quietFailureEvent,
} from "#/domain/quiet-failure";
import { analyticsAllowed } from "#/features/analytics/client";
import { BUILD_ID } from "#/lib/build-id";

/**
 * Sends one quiet failure (docs/quiet-failures.md) to our own server, which
 * stores it for a few days. Only while the person's usage-report choice
 * allows it (the same choice as analytics; the desktop app is opt-in). The
 * event is built by the shared scrubber: a kind, a control's name, the build,
 * web or desktop and its version, the route kind. Never text or ids.
 */
export const QUIET_FAILURES_PATH = "/api/quiet-failures";
/** One page load reports at most this many. */
export const MAX_PAGE_REPORTS = 20;
/** The same failure (kind, control, field, class) at most once in this time. */
const SAME_FAILURE_MS = 60_000;

let count = 0;
const lastSent = new Map<string, number>();

export function reportQuietFailure(
	input: QuietFailureInput,
	now: number = Date.now(),
) {
	try {
		if (typeof window === "undefined" || !analyticsAllowed()) return false;
		const bridge = desktopBridge();
		const event = quietFailureEvent(input, {
			build: BUILD_ID,
			client: bridge ? "desktop" : "web",
			...(bridge?.appVersion ? { clientVersion: bridge.appVersion } : {}),
			path: window.location.pathname,
		});
		const key = `${event.kind}|${event.control}|${event.field ?? ""}|${event.errorClass ?? ""}`;
		const previous = lastSent.get(key);
		if (previous !== undefined && now - previous < SAME_FAILURE_MS)
			return false;
		if (count >= MAX_PAGE_REPORTS) return false;
		lastSent.set(key, now);
		count += 1;
		void fetch(QUIET_FAILURES_PATH, {
			method: "POST",
			keepalive: true,
			credentials: "same-origin",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ events: [event] }),
		}).catch(() => {});
		return true;
	} catch {
		// Reporting never breaks the page.
		return false;
	}
}

/** Tests only. */
export function resetQuietFailureReports() {
	count = 0;
	lastSent.clear();
}
