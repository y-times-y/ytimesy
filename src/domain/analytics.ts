import { z } from "zod";
import { authFunnelEvent } from "./auth-funnel";
import { errorClassName } from "./diagnostics-event";
import { githubConnectionFailureReasons } from "./github-connection-callback";
import { harnessModelMetric, harnessToolMetric } from "./harness-performance";
import { interactionTimingEvent, webVitalEvent } from "./web-vitals";

/** Browser analytics path on our own origin (src/server/web/analytics-proxy.ts). */
export const ANALYTICS_PROXY_PATH = "/r";

const surface = z.enum(["workspace", "onboarding", "auth", "other"]);
/** What the desktop app's main process reports (packages/desktop, DESKTOP_EVENTS). */
export const DESKTOP_EVENT_NAMES = [
	"offline_shown",
	"page_crashed",
	"local_runner_started",
	"local_runner_refused",
	"local_turn_failed",
	"update_ready",
	"update_failed",
] as const;
const desktopEventName = z.enum(DESKTOP_EVENT_NAMES);
export type DesktopEventName = (typeof DESKTOP_EVENT_NAMES)[number];
const runtime = z.enum(["codex", "api"]);
const role = z.enum(["lead", "builder", "reader"]);
/** Where a turn ran: a cloud machine, or the user's own computer (docs/local-execution.md). */
const place = z.enum(["cloud", "device"]);
/** First-touch referral values, already bounded by referral-attribution.ts. */
const initialRef = z
	.string()
	.regex(/^[a-z0-9_-]{1,32}$/)
	.optional();
const initialValue = z
	.string()
	.regex(/^[a-z0-9._-]{1,64}$/)
	.optional();
/** Where the account first came from (user_attribution), when known. */
const initialAttribution = z.object({
	initial_ref: initialRef,
	initial_utm_source: initialValue,
	initial_utm_medium: initialValue,
	initial_utm_campaign: initialValue,
	initial_utm_content: initialValue,
	initial_utm_term: initialValue,
	initial_referrer_host: z
		.string()
		.regex(/^[a-z0-9.-]{1,100}$/)
		.optional(),
	initial_landing_path: z
		.string()
		.regex(/^\/[A-Za-z0-9/._~-]{0,119}$/)
		.optional(),
});
const connectSource = z.enum([
	"claude",
	"chatgpt",
	"grok",
	"api_key",
	"custom_endpoint",
]);
export type ConnectSource = z.infer<typeof connectSource>;
const connectStep = z.enum(["started", "connected", "failed"]);
export type ConnectStep = z.infer<typeof connectStep>;
export const serverAnalyticsEvents = {
	harness_model_completed: harnessModelMetric.extend({
		runtime,
		role,
		model_key: z.string().regex(/^[a-f0-9]{64}$/),
	}),
	harness_tool_completed: harnessToolMetric.extend({
		runtime,
		role,
		model_key: z.string().regex(/^[a-f0-9]{64}$/),
	}),
	/** The sign-up event (email, GitHub or Google), with its first touch. */
	account_created: initialAttribution,
	agent_created: z.object({ runtime, role }),
	turn_started: z.object({ runtime, role, place: place.optional() }),
	turn_finished: z.object({
		runtime,
		role,
		place: place.optional(),
		outcome: z.enum(["completed", "failed", "cancelled"]),
		duration_ms: z.number().finite().nonnegative().optional(),
	}),
	model_failover: z.object({
		runtime,
		role,
		reason: z.enum([
			"outage",
			"overloaded",
			"rate-limited",
			"usage-limit",
			"timeout",
			"plan-access",
			"plan-refused",
			"signed-out",
			"out-of-credit",
			"key-refused",
			"no-allowance",
		]),
		outcome: z.enum(["switched", "asked", "exhausted"]),
		same_model: z.boolean(),
		to_paid: z.boolean(),
	}),
	/** A Codex subscription request moved off a blocked network path. */
	codex_egress_failover: z.object({
		path: z.string().regex(/^(vpc|direct|relay-[1-8])$/),
		reason: z.enum([
			"challenge",
			"cloudflare-block",
			"forbidden-html",
			"unauthorized-html",
			"gateway-error",
			"redirect",
			"relay-unavailable",
			"transport",
			"timeout",
		]),
		outcome: z.enum(["switched", "exhausted"]),
	}),
	environment_started: z.object({ repositories: z.number().int().positive() }),
	environment_finished: z.object({
		outcome: z.enum(["ready", "failed"]),
	}),
	/** Onboarding, in order: where a new account stops (the browser may send nothing). */
	github_connect_started: z.object({}),
	github_connect_finished: z.object({
		outcome: z.enum(["connected", ...githubConnectionFailureReasons]),
	}),
	repositories_listed: z.object({
		repositories: z.number().int().nonnegative(),
	}),
	/** Connecting a plan or a key, step by step: where someone gives up before a first message. */
	model_connect: z.object({ source: connectSource, step: connectStep }),
	/** A computer paired for the first time (the desktop app or its command). */
	computer_connected: z.object({}),
	project_connected: z.object({ repositories: z.number().int().positive() }),
	pull_request_created: z.object({}),
};
export type ServerAnalyticsEvent = keyof typeof serverAnalyticsEvents;
export type ServerAnalyticsProperties<E extends ServerAnalyticsEvent> = z.input<
	(typeof serverAnalyticsEvents)[E]
>;
const sendStopReason = z.enum([
	"no_project",
	"no_folder",
	"computer_away",
	"github",
	"no_model",
	"claude_token",
	"model_unavailable",
	"models_loading",
	"low_memory",
]);
export type SendStopReason = z.infer<typeof sendStopReason>;
const firstStep = z.enum(["typed", "model_picker_opened"]);
export type FirstStep = z.infer<typeof firstStep>;
export const analyticsEvents = {
	app_viewed: z.object({
		surface,
		initial_ref: initialRef,
		initial_utm_source: initialValue,
	}),
	prompt_submitted: z.object({
		runtime: z.enum(["codex", "api"]),
		attempts: z.number().int().min(1).max(5),
	}),
	/** Enter or Send went nowhere: what was missing. Sent once per reason and visit. */
	send_stopped: z.object({ reason: sendStopReason }),
	/** Before a first message: typed something, opened the model picker. Sent once per step and visit. */
	first_step: z.object({ step: firstStep }),
	inspector_opened: z.object({
		panel: z.enum(["files", "diff", "terminal", "desktop"]),
	}),
	/** A Core Web Vital measured in this visitor's browser (web-vitals.ts). */
	web_vital: webVitalEvent,
	/** One step of email sign-up or sign-in: view, submit, error kind, code sent, verified. */
	auth_funnel: authFunnelEvent,
	/** How long a key interaction took for this visitor (web-vitals.ts). */
	interaction_timing: interactionTimingEvent,
	/** The desktop app opened the web app (once per page load in the app). */
	desktop_opened: z.object({}),
	/** Something the desktop app itself saw, relayed through this page (so consent applies). */
	desktop_event: z.object({
		name: desktopEventName,
		/** Why a turn failed here: the error's class name, never its text. */
		error_class: errorClassName.optional().catch(undefined),
	}),
	/** "Continue in the cloud" from the desktop's list of local sessions ended. */
	local_handoff_finished: z.object({
		outcome: z.enum(["done", "error", "cancelled"]),
		agent: z
			.enum(["claude", "codex", "opencode", "pi", "grok", "gemini", "cursor"])
			.optional(),
	}),
};
export type AnalyticsEvent = keyof typeof analyticsEvents;

/** The system a browser runs on, one word: no version, no model, no browser. */
function webOs(browser: {
	readonly userAgent: string;
	readonly maxTouchPoints: number;
}) {
	const ua = browser.userAgent;
	if (/Android/.test(ua)) return "android" as const;
	if (/iPhone|iPad|iPod/.test(ua)) return "ios" as const;
	if (/Windows/.test(ua)) return "windows" as const;
	// An iPad's Safari says it is a Mac; no Mac has a touch screen.
	if (/Macintosh/.test(ua))
		return browser.maxTouchPoints > 1 ? ("ios" as const) : ("mac" as const);
	if (/Linux|X11|CrOS/.test(ua)) return "linux" as const;
	return "other" as const;
}

/**
 * Where a browser event came from, added to every event the page sends:
 * the web with the kind of system its browser runs on, or the desktop app with
 * its version and OS (never anything about the device beyond that).
 */
export function analyticsClientContext(
	desktop: { readonly appVersion: string; readonly platform: string } | null,
	browser: { readonly userAgent: string; readonly maxTouchPoints: number },
) {
	if (!desktop) return { client: "web" as const, web_os: webOs(browser) };
	const version = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.]{1,20})?$/.test(
		desktop.appVersion,
	)
		? desktop.appVersion
		: "unknown";
	const os = ["darwin", "win32", "linux"].includes(desktop.platform)
		? desktop.platform
		: "other";
	return {
		client: "desktop" as const,
		desktop_version: version,
		desktop_os: os,
	};
}
export type AnalyticsProperties<E extends AnalyticsEvent> = z.input<
	(typeof analyticsEvents)[E]
>;

export function analyticsSurface(pathname: string): z.infer<typeof surface> {
	if (pathname === "/") return "workspace";
	if (pathname === "/onboarding") return "onboarding";
	if (pathname.startsWith("/auth/")) return "auth";
	return "other";
}

/** Allow categories, never arbitrary text or SDK URL/referrer data. */
/**
 * The page a $pageview names, for PostHog's Web analytics: origin and path
 * only, with project pages collapsed to /projects (their ids are not
 * analytics). Sign-in pages are not counted (reset tokens live there).
 */
export function pageviewPath(pathname: string): string | null {
	if (pathname === "/auth" || pathname.startsWith("/auth/")) return null;
	if (pathname === "/projects" || pathname.startsWith("/projects/"))
		return "/projects";
	return pathname.slice(0, 200);
}

/** Time and scroll on the previous page, numbers only (PostHog's names). */
const PREVIOUS_PAGE_NUMBERS = [
	"$prev_pageview_id",
	"$prev_pageview_duration",
	"$prev_pageview_last_scroll",
	"$prev_pageview_last_scroll_percentage",
	"$prev_pageview_max_scroll",
	"$prev_pageview_max_scroll_percentage",
	"$prev_pageview_last_content",
	"$prev_pageview_last_content_percentage",
	"$prev_pageview_max_content",
	"$prev_pageview_max_content_percentage",
];
const WEB_VITALS = ["LCP", "INP", "CLS", "FCP"];

const finiteNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);

/** The page an automatic event names: origin and the cleaned path, or null. */
function pageLocation(properties: Record<string, unknown>) {
	if (typeof properties.$current_url !== "string") return null;
	let url: URL;
	try {
		url = new URL(properties.$current_url);
	} catch {
		return null;
	}
	const path = pageviewPath(url.pathname);
	if (path === null) return null;
	return {
		$current_url: `${url.origin}${path}`,
		$host: url.host,
		$pathname: path,
	};
}

/** $pageview and $pageleave: the page, referring domain and previous-page numbers. */
function pageviewProperties(
	properties: Record<string, unknown>,
): Record<string, unknown> | null {
	const location = pageLocation(properties);
	if (!location) return null;
	const referrer = properties.$referring_domain;
	const previousPath =
		typeof properties.$prev_pageview_pathname === "string"
			? pageviewPath(properties.$prev_pageview_pathname)
			: null;
	return {
		...location,
		...(typeof referrer === "string" &&
		/^[a-z0-9.-]{1,100}$|^\$direct$/.test(referrer)
			? { $referring_domain: referrer }
			: {}),
		...(previousPath === null ? {} : { $prev_pageview_pathname: previousPath }),
		...Object.fromEntries(
			PREVIOUS_PAGE_NUMBERS.filter((key) => finiteNumber(properties[key])).map(
				(key) => [key, properties[key]],
			),
		),
	};
}

/**
 * $web_vitals, for PostHog's Web vitals page: each metric's value only. The
 * SDK's per-metric attribution (element selectors, URLs) is dropped.
 */
function webVitalsProperties(
	properties: Record<string, unknown>,
): Record<string, unknown> | null {
	const location = pageLocation(properties);
	if (!location) return null;
	const values = Object.fromEntries(
		WEB_VITALS.map((name) => `$web_vitals_${name}_value`)
			.filter((key) => finiteNumber(properties[key]))
			.map((key) => [key, properties[key]]),
	);
	return Object.keys(values).length > 0 ? { ...location, ...values } : null;
}

export function filteredAnalyticsProperties(
	event: string,
	properties: Record<string, unknown>,
): Record<string, unknown> | null {
	if (event === "$pageview" || event === "$pageleave")
		return pageviewProperties(properties);
	if (event === "$web_vitals") return webVitalsProperties(properties);
	if (event === "$identify")
		return typeof properties.$anon_distinct_id === "string"
			? { $anon_distinct_id: properties.$anon_distinct_id }
			: {};
	if (!Object.hasOwn(analyticsEvents, event)) return null;
	const result = analyticsEvents[event as AnalyticsEvent].safeParse(properties);
	return result.success ? result.data : null;
}
