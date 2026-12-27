import { RouterProvider } from "@tanstack/react-router";
import { hydrateStart } from "@tanstack/react-start/client";
import { StrictMode, startTransition } from "react";
import { hydrateRoot } from "react-dom/client";
import { desktopBridge } from "./domain/desktop-bridge";
import { hydratePageNow } from "./features/app/hydrate-page-now";
import { readyToHydrate } from "./features/app/hydration-ready";
import {
	recoverFromStaleChunks,
	watchForNewBuild,
} from "./features/app/new-build-reload";
import { reportRedraw } from "./features/app/redraw-report";
import { hideLeftoverPage } from "./features/workspace/browser-layer";

// Before any route's code loads: a chunk the last deploy removed reloads the tab.
recoverFromStaleChunks();

// The desktop app's browser page outlives a page load: one still on top is hidden.
const builtInBrowser = desktopBridge()?.browser;
if (builtInBrowser) hideLeftoverPage(sessionStorage, builtInBrowser);

// TanStack Start's own client entry, except that React hydrates once
// nothing in the server HTML would suspend (see readyToHydrate).
void hydrateStart().then(async (router) => {
	await readyToHydrate(router);
	startTransition(() => {
		const root = hydrateRoot(
			document,
			<StrictMode>
				<RouterProvider router={router} />
			</StrictMode>,
			{ onRecoverableError: reportRedraw },
		);
		hydratePageNow(root);
	});
	watchForNewBuild(router);
	// Crash forensics is not needed for the first paint: its code loads after it.
	void import("./features/app/heap-watch")
		.then((watch) => watch.startHeapWatch())
		.catch(() => {});
	// Quiet failures (docs/quiet-failures.md): a control with no effect, an
	// undelivered send, a shown model or place that differs, an error toast,
	// a page error after load. Loaded after the first paint, like the above.
	void import("./features/app/quiet-failure-page")
		.then((page) => page.startQuietFailurePage())
		.catch(() => {});
});
