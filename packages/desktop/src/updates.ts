/**
 * Auto-update (electron-updater): installed builds look at their channel's
 * feed (stable or beta, docs/desktop-release.md) shortly after launch and
 * every few hours, and download what it names in the background. It is
 * installed when the person quits, or from the menu's "Restart to Update";
 * never by itself, and every quit asks first while a local chat runs here
 * (main.ts), so an update never cuts a local turn off.
 *
 * The feed is the source of truth, downgrades included: pointing a channel
 * back at the previous release rolls every app on it back (allowDowngrade),
 * and its `stagingPercentage` rolls a release out to part of them first.
 * Development runs and unpackaged builds never check.
 */
import type { AppUpdater } from "electron-updater";

export type UpdateChannel = "stable" | "beta";

/**
 * No feed takes an app below this version, a rollback included: raise it
 * when a release fixes a security problem, so a rolled-back or tampered feed
 * cannot bring the problem back.
 */
export const MINIMUM_VERSION = "0.1.0";

/** Numeric compare of x.y.z (a pre-release counts as its x.y.z). */
export function atLeast(version: string, minimum: string) {
	const parts = (value: string) =>
		value
			.split("-")[0]
			?.split(".")
			.map((part) => Number(part) || 0) ?? [];
	const a = parts(version);
	const b = parts(minimum);
	for (let i = 0; i < 3; i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	}
	return true;
}

/**
 * Each channel's feed: a GitHub release that only holds the latest*.yml of
 * the version promoted to it (their URLs point at that version's release).
 */
export const UPDATE_FEEDS: Record<UpdateChannel, string> = {
	stable:
		"https://github.com/y-times-y/ytimesy/releases/download/desktop-stable",
	beta: "https://github.com/y-times-y/ytimesy/releases/download/desktop-beta",
};

export const FIRST_CHECK_DELAY_MS = 30_000;
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

export type UpdateState =
	| { readonly kind: "idle" }
	| { readonly kind: "checking" }
	| { readonly kind: "downloading"; readonly version: string }
	| { readonly kind: "ready"; readonly version: string }
	| { readonly kind: "failed"; readonly message: string };

/** What the menu says about updates, from the updater's state. */
export function updateMenuLabel(state: UpdateState) {
	switch (state.kind) {
		case "ready":
			return `Restart to Update (${state.version})`;
		case "downloading":
			return `Downloading ${state.version}…`;
		case "checking":
			return "Checking for Updates…";
		default:
			return "Check for Updates…";
	}
}

/** Whether this run should look for updates at all. */
export function updatesEnabled(input: {
	readonly packaged: boolean;
	readonly env: NodeJS.ProcessEnv;
	readonly platform: NodeJS.Platform;
}) {
	if (!input.packaged) return false;
	if (input.env.YTIMESY_DISABLE_UPDATES === "1") return false;
	// A Linux .deb is updated by its package manager; AppImage updates itself.
	if (input.platform === "linux" && !input.env.APPIMAGE) return false;
	return true;
}

export function startUpdates(input: {
	readonly updater: AppUpdater;
	readonly channel?: UpdateChannel;
	readonly onState: (state: UpdateState) => void;
	readonly report: (name: "update_ready" | "update_failed") => void;
	readonly feedUrl?: string;
	readonly timers?: {
		readonly setTimeout: typeof setTimeout;
		readonly setInterval: typeof setInterval;
	};
}) {
	const { updater } = input;
	const timers = input.timers ?? { setTimeout, setInterval };
	let state: UpdateState = { kind: "idle" };
	const set = (next: UpdateState) => {
		state = next;
		input.onState(next);
	};
	updater.autoDownload = true;
	updater.autoInstallOnAppQuit = true;
	// The channel's feed decides the version, an older one too (a rollback,
	// or leaving beta for stable).
	updater.allowDowngrade = true;
	updater.isUpdateSupported = (info) => atLeast(info.version, MINIMUM_VERSION);
	updater.allowPrerelease = false;
	updater.setFeedURL({
		provider: "generic",
		url: input.feedUrl ?? UPDATE_FEEDS[input.channel ?? "stable"],
	});
	updater.on("checking-for-update", () => set({ kind: "checking" }));
	updater.on("update-available", (info) =>
		set({ kind: "downloading", version: info.version }),
	);
	updater.on("update-not-available", () => set({ kind: "idle" }));
	updater.on("update-downloaded", (info) => {
		set({ kind: "ready", version: info.version });
		input.report("update_ready");
	});
	updater.on("error", (error) => {
		set({ kind: "failed", message: error?.message ?? "update failed" });
		input.report("update_failed");
	});
	const check = () => {
		if (state.kind === "ready" || state.kind === "downloading") return;
		void updater.checkForUpdates().catch(() => undefined);
	};
	const first = timers.setTimeout(check, FIRST_CHECK_DELAY_MS);
	const every = timers.setInterval(check, CHECK_EVERY_MS);
	(first as { unref?: () => void }).unref?.();
	(every as { unref?: () => void }).unref?.();
	return {
		state: () => state,
		/** The menu's item: check now, or install the downloaded version. */
		menuAction() {
			if (state.kind === "ready") updater.quitAndInstall();
			else check();
		},
		/** Another channel: its feed from now on, checked at once. */
		setChannel(channel: UpdateChannel) {
			updater.setFeedURL({ provider: "generic", url: UPDATE_FEEDS[channel] });
			set({ kind: "idle" });
			check();
		},
		/** Now, not at the next timer (a version that does not start well). */
		checkNow: check,
	};
}
