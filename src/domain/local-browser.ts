/**
 * The built-in browser of the desktop app, as a local chat's agent sees it
 * (docs/local-execution.md). The agent's tools run in the runner worker; the
 * page itself lives in the main process (packages/desktop/src/browser). This
 * is the message between them: one call, one answer, plain data.
 */

/**
 * The page tools the browser's helper serves (docs/browser-tools-review.md),
 * under the names a chat sees. The first group only looks; the second changes
 * the page and counts against a turn's action cap.
 */
export const BROWSER_READ_TOOLS = [
	"browser_page_info",
	"browser_wait",
	"browser_wait_for_load",
	"browser_wait_for_element",
	"browser_wait_for_network_idle",
] as const;
export const BROWSER_ACTION_TOOLS = [
	"browser_click",
	"browser_type",
	"browser_fill",
	"browser_press",
	"browser_dispatch_key",
	"browser_scroll",
	"browser_js",
] as const;
export type BrowserPageTool =
	| (typeof BROWSER_READ_TOOLS)[number]
	| (typeof BROWSER_ACTION_TOOLS)[number];

/** One thing the agent asks the browser to do. */
export type BrowserCall =
	| { readonly action: "open"; readonly url: string }
	| { readonly action: "screenshot" }
	| {
			readonly action: "tool";
			readonly tool: BrowserPageTool;
			readonly args: Readonly<Record<string, unknown>>;
	  }
	| {
			readonly action: "inspect";
			readonly url: string;
			readonly assertions: readonly {
				readonly selector: string;
				readonly expectedText?: string;
				readonly visible: boolean;
			}[];
			readonly observeMilliseconds: number;
	  };

export type BrowserAnswer =
	| { readonly ok: true; readonly result: unknown }
	| { readonly ok: false; readonly error: string };

/** What a tool holds: asks the browser, gets plain data back or an Error with a short reason. */
export type LocalBrowserPort = {
	call(call: BrowserCall, signal?: AbortSignal): Promise<unknown>;
};

/** One turn's route to the browser. */
export type LocalBrowserTurn = LocalBrowserPort & {
	/** The turn is over: the browser stops showing that the agent uses it. */
	end(): void;
};

/** The runner's route to the browser: every call names its chat and turn. */
export type LocalBrowserLink = {
	turn(chatId: string, turnId: string): LocalBrowserTurn;
};

/** Limits (the main process enforces them; the tools state them). */
export const BROWSER_LIMITS = {
	/** Most calls of any kind in one turn. */
	callsPerTurn: 400,
	/** Most page-changing calls (open, click, type, key, page) in one turn. */
	actionsPerTurn: 200,
	/** One call may take this long before it fails (waits add their own length). */
	callTimeoutMs: 30_000,
	/** Opening a page: how long it may load before it is stopped, and the whole call's limit. */
	openLoadMs: 25_000,
	openTimeoutMs: 45_000,
	/** Slack added to a wait tool's own length. */
	waitMarginMs: 10_000,
	/** Helpers the app starts for one turn (a helper that keeps stopping ends the browser for the turn). */
	helperStartsPerTurn: 4,
	/** A screenshot's longest side and encoded size. */
	screenshotSide: 1280,
	screenshotBytes: 1_500_000,
} as const;
