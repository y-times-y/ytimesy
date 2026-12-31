/**
 * What the desktop app's page says about app updates. The app shell is
 * updated only through its updater (packages/desktop/src/updates.ts); the
 * page always comes from the server, so a page newer than the app is not an
 * app problem and never says so. The page shows one prompt, when an update
 * is ready: "Update ready" with Restart to update / Remind me later, and a
 * full-window "Updating…" from the click until the app quits.
 */

import { shownDesktopVersion } from "./desktop-version";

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
	/** Restarting into the new version now (older apps never say this). */
	| { readonly kind: "installing"; readonly version: string }
	/** A new version exists but this build cannot install it (unsigned on macOS): download it by hand. */
	| {
			readonly kind: "manual";
			readonly version: string;
			readonly snoozed: boolean;
	  }
	/** The server's oldest supported version is above this app: update before going on. */
	| {
			readonly kind: "required";
			/** What to install. */
			readonly version: string;
			readonly minimum: string;
			readonly ready: boolean;
			readonly downloading: boolean;
			/** This build cannot install updates: the button opens the download page. */
			readonly manual: boolean;
			readonly chatRunning: boolean;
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
	/** The page cannot be used until it is dealt with ("Update required"); quitting is never blocked. */
	readonly blocking?: boolean;
	/** The primary action is waiting on something (a download): shown, not pressable. */
	readonly working?: boolean;
};

/** Why a build that cannot install updates sends the person to the website. */
export const MANUAL_UPDATE_NOTE =
	"Updates need a signed build; download the new version from the website.";

/** The same state with its version as this person reads it (shownDesktopVersion). */
function withShownVersion<T extends AppUpdateView | null>(
	update: T,
	channel: "stable" | "beta" | null,
): T {
	return update && "version" in update
		? { ...update, version: shownDesktopVersion(update.version, channel) }
		: update;
}

/**
 * The single prompt, or null. `asking`: the person pressed Restart to update while
 * a local chat runs, so the question about waiting is on screen.
 */
export function updatePrompt(input: {
	readonly update: AppUpdateView | null;
	readonly asking: boolean;
	/** The channel this app follows; null while it has not said. */
	readonly channel?: "stable" | "beta" | null;
}): UpdatePrompt | null {
	const { update: raw, asking } = input;
	const update = withShownVersion(raw, input.channel ?? null);
	if (update?.kind === "required") return requiredPrompt(update);
	if (update?.kind === "manual") {
		if (update.snoozed) return null;
		return {
			title: `ytimesy ${update.version} is available`,
			primary: { kind: "install", label: "Download" },
			secondary: { kind: "later", label: "Remind me later" },
			tooltip: MANUAL_UPDATE_NOTE,
		};
	}
	if (!update || update.kind !== "ready") return null;
	if (update.snoozed && !update.forced) return null;
	if (update.installWhenIdle)
		return {
			title: "Updating when your chat finishes",
			primary: { kind: "cancel-wait", label: "Cancel" },
			secondary: null,
			tooltip: "ytimesy restarts by itself once no chat is running here.",
		};
	if (asking && update.chatRunning)
		return {
			title: "A chat is still running here. Update when it finishes?",
			primary: { kind: "install-when-idle", label: "Update when it finishes" },
			secondary: { kind: "back", label: "Cancel" },
			tooltip: "Restarting now would stop the chat.",
		};
	return {
		title: `Update ready: ytimesy ${update.version}`,
		primary: { kind: "install", label: "Restart to update" },
		secondary: update.forced
			? null
			: { kind: "later", label: "Remind me later" },
		tooltip: update.forced
			? "This version has a security fix, so the update cannot be put off."
			: "ytimesy restarts by itself. It also installs the next time you quit.",
	};
}

/** The blocking prompt for an app below the server's minimum version. */
function requiredPrompt(
	update: Extract<AppUpdateView, { kind: "required" }>,
): UpdatePrompt {
	const title = `Update required: ytimesy ${update.version}`;
	const tooltip = `This version of ytimesy is no longer supported (${update.minimum} or newer is needed).`;
	if (update.installWhenIdle)
		return {
			title: "Updating when your chat finishes",
			primary: { kind: "cancel-wait", label: "Cancel" },
			secondary: null,
			tooltip,
			blocking: true,
		};
	if (update.manual)
		return {
			title,
			primary: { kind: "install", label: "Download" },
			secondary: null,
			tooltip: `${MANUAL_UPDATE_NOTE} ${tooltip}`,
			blocking: true,
		};
	return {
		title,
		primary: {
			kind: "install",
			label: update.downloading
				? "Downloading…"
				: update.ready
					? "Restart to update"
					: "Update now",
		},
		secondary: null,
		tooltip,
		blocking: true,
		...(update.downloading ? { working: true } : {}),
	};
}

/** The one line Settings shows next to "Check for updates"; null says nothing. */
export function updateStatusLine(
	raw: AppUpdateView | null,
	channel: "stable" | "beta" | null = null,
) {
	const update = withShownVersion(raw, channel);
	switch (update?.kind) {
		case "current":
			return "You're up to date";
		case "checking":
			return "Checking for updates";
		case "downloading":
			return "Downloading update";
		case "ready":
			return `Update ready: ${update.version}`;
		case "installing":
			return "Updating";
		case "manual":
			return `Version ${update.version} is available. Download it from the website`;
		case "required":
			return `Update required: ${update.version}`;
		case "failed":
			return "Update failed. Try again";
		default:
			return null;
	}
}

/** "Updating…" on screen; `confirmed` once the app itself said it is installing. */
export type Updating = { readonly confirmed: boolean } | null;

/**
 * "Updating…" after the app's next word. Apps before 0.2.0-beta.11 never say
 * "installing", so for them the click starts it (`{ confirmed: false }`) and it
 * stays until they quit. It goes away when the app says it did not happen: a
 * failure, a chat that is still running, or the offer again after "installing".
 */
export function updatingAfter(
	current: Updating,
	update: AppUpdateView | null,
): Updating {
	if (update?.kind === "installing") return { confirmed: true };
	if (!current || current.confirmed) return null;
	const waiting =
		(update?.kind === "ready" ||
			(update?.kind === "required" && update.ready)) &&
		!update.chatRunning;
	return waiting ? current : null;
}
