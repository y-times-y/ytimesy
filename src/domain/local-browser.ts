/**
 * The built-in browser of the desktop app, as a local chat's agent sees it
 * (docs/local-execution.md). The agent's tools run in the runner worker; the
 * page itself lives in the main process (packages/desktop/src/browser). This
 * is the message between them: one call, one answer, plain data.
 */

/** One thing the agent asks the browser to do. */
export type BrowserCall =
	| { readonly action: "open"; readonly url: string }
	| { readonly action: "snapshot" }
	| { readonly action: "screenshot" }
	| { readonly action: "click"; readonly ref: string }
	| {
			readonly action: "type";
			readonly ref: string;
			readonly text: string;
			readonly submit?: boolean;
	  }
	| { readonly action: "key"; readonly key: string }
	| {
			readonly action: "page";
			readonly do: "scroll" | "wait" | "back" | "forward" | "reload";
			readonly direction?: "up" | "down";
			readonly text?: string;
			readonly milliseconds?: number;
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
	/** One call may take this long before it fails. */
	callTimeoutMs: 30_000,
	/** Text of a snapshot. */
	snapshotChars: 12_000,
	/** Elements listed in a snapshot. */
	snapshotElements: 150,
	/** A screenshot's longest side and encoded size. */
	screenshotSide: 1280,
	screenshotBytes: 1_500_000,
} as const;
