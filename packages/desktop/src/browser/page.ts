/**
 * One built-in browser page, as the main process sees it: its address and
 * title, loading a checked URL, and (for the read-only inspection) the DevTools
 * protocol and the page's console and network events. Electron's `WebContents`
 * is behind it; a test replaces it with a fake. The agent's own page tools go
 * through the helper (tools.ts), not through this.
 */

export type PageEvent =
	| { readonly kind: "console"; readonly type: string; readonly text: string }
	| {
			readonly kind: "request";
			readonly url: string;
			readonly method: string;
			readonly status: number;
	  };

/** One page, as the driver needs it. */
export interface PageSurface {
	url(): string;
	title(): string;
	/** Loads a URL (already checked by the policy); resolves when it stops loading or fails. */
	load(url: string): Promise<void>;
	cdp<T = Record<string, unknown>>(
		method: string,
		params?: Record<string, unknown>,
	): Promise<T>;
	/** Console and network events, while observing. */
	observe(listener: (event: PageEvent) => void): () => void;
}
