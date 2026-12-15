import { classifyNavigation } from "./navigation.ts";

/** A link that did not reach the browser: the page shows it with Copy and Open. */
export type LinkFailure = {
	readonly url: string;
	/** "failed": the system refused the hand-off; "blocked": not something the app opens. */
	readonly reason: "failed" | "blocked";
};

export type LinkOpenerDeps = {
	readonly appOrigin: string;
	readonly openExternal: (url: string) => Promise<void> | void;
	readonly onFailure: (failure: LinkFailure) => void;
};

/**
 * The one way a clicked link reaches the person's browser. The hand-off is
 * awaited, so a refusal is seen (it used to be dropped with `void`), and a
 * link the app will not open is reported instead of vanishing.
 */
export function createLinkOpener(deps: LinkOpenerDeps) {
	const hand = async (url: string) => {
		try {
			await deps.openExternal(url);
			return true;
		} catch {
			return false;
		}
	};
	return {
		/** A link was clicked: opens it in the browser, or reports why not. */
		async open(url: string) {
			if (classifyNavigation(url, deps.appOrigin) !== "external") {
				deps.onFailure({ url, reason: "blocked" });
				return false;
			}
			if (await hand(url)) return true;
			deps.onFailure({ url, reason: "failed" });
			return false;
		},
		/** The page's Open button: the same hand-off, answered to the page (which shows a failure). */
		async retry(url: string) {
			if (classifyNavigation(url, deps.appOrigin) !== "external") return false;
			return hand(url);
		},
	};
}
