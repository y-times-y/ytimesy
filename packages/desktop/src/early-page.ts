import type { Session } from "electron";

/**
 * The first page is asked for while the app is still starting, and its answer
 * waits until everything the page can call is there (`ready`). The page itself
 * is the server's own answer to this launch: nothing is saved, so it is never
 * an old version or another account's.
 */
export function holdFirstPage(
	webRequest: Pick<Session["webRequest"], "onHeadersReceived">,
	origin: string,
	ready: Promise<unknown>,
) {
	let open = false;
	webRequest.onHeadersReceived(
		{ urls: [`${origin}/*`], types: ["mainFrame"] },
		(_details, answer) => {
			if (open) return answer({});
			void ready.then(() => answer({}));
		},
	);
	void ready.then(() => {
		open = true;
		// Only a launch needs it: later pages load without this step.
		webRequest.onHeadersReceived(null);
	});
}

/**
 * Loads the window's page: `target`, or the page the app was started for. That
 * one is known only when the app has started (`first`), so the app's own page
 * is asked for meanwhile, and replaced only when the start was for another.
 */
export async function loadFirstPage(input: {
	readonly origin: string;
	readonly target: string | null;
	readonly started: () => boolean;
	readonly first: Promise<string>;
	readonly load: (url: string) => void;
}) {
	if (input.target !== null || input.started()) {
		input.load(input.target ?? (await input.first));
		return;
	}
	input.load(input.origin);
	const first = await input.first;
	if (first !== input.origin) input.load(first);
}
