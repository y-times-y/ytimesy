/**
 * What the desktop app's page says about app updates. The app shell is
 * updated only through its updater (packages/desktop/src/updates.ts); the
 * page always comes from the server, so a page newer than the app is not an
 * app problem and never says so. The page shows one prompt, when an update
 * has been downloaded: "Update ready" with Install now / Remind me later.
 */

/** The updater's state as the page sees it (`off`: unpackaged or updates disabled). */
export type AppUpdateView =
	| { readonly kind: "off" }
	| { readonly kind: "idle" }
	| { readonly kind: "current" }
	| { readonly kind: "checking" }
	| { readonly kind: "downloading"; readonly version: string }
	| {
			readonly kind: "ready";
			readonly version: string;
			/** The app is below the minimum version: no putting it off. */
			readonly forced: boolean;
			/** "Remind me later" is in effect for this version. */
			readonly snoozed: boolean;
			/** A local chat is running on this computer. */
			readonly chatRunning: boolean;
			/** It installs by itself when the last local chat ends. */
			readonly installWhenIdle: boolean;
	  }
	| { readonly kind: "failed" };

export type UpdatePromptAction =
	| "install"
	| "later"
	| "install-when-idle"
	| "back"
	| "cancel-wait";

export type UpdatePrompt = {
	readonly title: string;
	readonly primary: {
		readonly kind: UpdatePromptAction;
		readonly label: string;
	};
	readonly secondary: null | {
		readonly kind: UpdatePromptAction;
		readonly label: string;
	};
	/** Detail behind a tooltip, never in the note. */
	readonly tooltip: string | null;
};

/**
 * The single prompt, or null. `asking`: the person pressed Install now while
 * a local chat runs, so the question about waiting is on screen.
 */
export function updatePrompt(input: {
	readonly update: AppUpdateView | null;
	readonly asking: boolean;
}): UpdatePrompt | null {
	const { update, asking } = input;
	if (!update || update.kind !== "ready") return null;
	if (update.snoozed && !update.forced) return null;
	if (update.installWhenIdle)
		return {
			title: "Installing when your chat finishes",
			primary: { kind: "cancel-wait", label: "Cancel" },
			secondary: null,
			tooltip: "ytimesy restarts by itself once no chat is running here.",
		};
	if (asking && update.chatRunning)
		return {
			title: "A chat is still running here. Install when it finishes?",
			primary: { kind: "install-when-idle", label: "Install when it finishes" },
			secondary: { kind: "back", label: "Cancel" },
			tooltip: "Installing now would stop the chat.",
		};
	return {
		title: `Update ready: ytimesy ${update.version}`,
		primary: { kind: "install", label: "Install now" },
		secondary: update.forced
			? null
			: { kind: "later", label: "Remind me later" },
		tooltip: update.forced
			? "This version has a security fix, so the update cannot be put off."
			: "ytimesy restarts by itself. It also installs the next time you quit.",
	};
}

/** The one line Settings shows next to "Check for updates"; null says nothing. */
export function updateStatusLine(update: AppUpdateView | null) {
	switch (update?.kind) {
		case "current":
			return "You're up to date";
		case "checking":
			return "Checking for updates";
		case "downloading":
			return "Downloading update";
		case "ready":
			return `Update ready: ${update.version}`;
		case "failed":
			return "Update failed. Try again";
		default:
			return null;
	}
}
