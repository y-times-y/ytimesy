/**
 * Auto-update (electron-updater): installed builds look at their channel's
 * feed (stable or beta, docs/desktop-release.md) shortly after launch and
 * every few hours, and download what it names in the background. A
 * downloaded update is offered once ("Install now" / "Remind me later", the
 * page's prompt); Install now quits, installs and starts the new version by
 * itself. Remind me later snoozes it (SNOOZE_MS, saved, so a relaunch does
 * not ask again at once) and it still installs when the person quits. It is
 * never installed on its own while a local chat runs here: it waits for the
 * last turn (installWhenIdle), and every quit asks first (main.ts). Only an
 * app below MINIMUM_VERSION cannot put the question off.
 *
 * The feed is the source of truth, downgrades included: pointing a channel
 * back at the previous release rolls every app on it back (allowDowngrade),
 * and its `stagingPercentage` rolls a release out to part of them first.
 * Development runs and unpackaged builds never check.
 */
import type { AppUpdater } from "electron-updater";
import type { AppUpdateView } from "../../../src/domain/desktop-update.ts";

export type UpdateChannel = "stable" | "beta";

/**
 * No feed takes an app below this version, a rollback included: raise it
 * when a release fixes a security problem, so a rolled-back or tampered feed
 * cannot bring the problem back. An app below it cannot put the update off.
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
/** How long "Remind me later" is quiet. */
export const SNOOZE_MS = 4 * 60 * 60 * 1000;

/** The saved "Remind me later": for this version, until this time. */
export type Snooze = { readonly version: string; readonly until: number };

export type UpdateState =
	| { readonly kind: "idle" }
	| { readonly kind: "current" }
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
		case "failed":
			return "Update Failed. Try Again…";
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
	/** This app's version: below MINIMUM_VERSION the update cannot be put off. */
	readonly currentVersion?: string;
	/** Where "Remind me later" is kept between launches. */
	readonly snooze?: {
		readonly read: () => Snooze | null;
		readonly write: (value: Snooze | null) => void;
	};
	/** Whether a local chat is running on this computer. */
	readonly localBusy?: () => boolean;
	readonly firstCheckDelayMs?: number;
	readonly timers?: {
		readonly setTimeout: typeof setTimeout;
		readonly setInterval: typeof setInterval;
	};
}) {
	const { updater } = input;
	const timers = input.timers ?? { setTimeout, setInterval };
	const forced = !atLeast(
		input.currentVersion ?? MINIMUM_VERSION,
		MINIMUM_VERSION,
	);
	const busy = () => input.localBusy?.() ?? false;
	let state: UpdateState = { kind: "idle" };
	let waitForIdle = false;
	let snooze: Snooze | null = input.snooze?.read() ?? null;
	let snoozeTimer: ReturnType<typeof setTimeout> | undefined;
	const snoozed = () =>
		!forced &&
		state.kind === "ready" &&
		snooze?.version === state.version &&
		snooze.until > Date.now();
	/** Tells the page again when the snooze ends. */
	const armSnoozeTimer = () => {
		clearTimeout(snoozeTimer);
		if (!snoozed() || !snooze) return;
		snoozeTimer = timers.setTimeout(
			() => input.onState(state),
			snooze.until - Date.now() + 1,
		);
		(snoozeTimer as { unref?: () => void }).unref?.();
	};
	const set = (next: UpdateState) => {
		state = next;
		if (next.kind !== "ready") waitForIdle = false;
		armSnoozeTimer();
		input.onState(next);
	};
	// Not silent; the new version starts again by itself.
	const installNow = () => updater.quitAndInstall(false, true);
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
	updater.on("update-not-available", () => set({ kind: "current" }));
	updater.on("update-downloaded", (info) => {
		set({ kind: "ready", version: info.version });
		input.report("update_ready");
	});
	// Quiet: reported, and shown only in the menu and Settings; the next
	// interval tries again.
	updater.on("error", (error) => {
		set({ kind: "failed", message: error?.message ?? "update failed" });
		input.report("update_failed");
	});
	const check = () => {
		if (state.kind === "ready" || state.kind === "downloading") return;
		void updater.checkForUpdates().catch(() => undefined);
	};
	const first = timers.setTimeout(
		check,
		input.firstCheckDelayMs ?? FIRST_CHECK_DELAY_MS,
	);
	const every = timers.setInterval(check, CHECK_EVERY_MS);
	(first as { unref?: () => void }).unref?.();
	(every as { unref?: () => void }).unref?.();
	return {
		state: () => state,
		/** The state as the page sees it (no message text). */
		view(): AppUpdateView {
			if (state.kind === "failed") return { kind: "failed" };
			if (state.kind !== "ready") return state;
			return {
				kind: "ready",
				version: state.version,
				forced,
				snoozed: snoozed(),
				chatRunning: busy(),
				installWhenIdle: waitForIdle,
			};
		},
		/** The menu's item: check now, or install the downloaded version. */
		menuAction() {
			if (state.kind === "ready") installNow();
			else check();
		},
		/** "Install now": never while a local chat runs ("busy": ask first). */
		install(): "installing" | "busy" | "none" {
			if (state.kind !== "ready") return "none";
			if (busy()) return "busy";
			installNow();
			return "installing";
		},
		/** "Remind me later": quiet for SNOOZE_MS (never below the minimum version). */
		remindLater() {
			if (state.kind !== "ready" || forced) return;
			snooze = { version: state.version, until: Date.now() + SNOOZE_MS };
			input.snooze?.write(snooze);
			armSnoozeTimer();
			input.onState(state);
		},
		/** "Install when it finishes": installs when the last local chat ends. */
		installWhenIdle() {
			if (state.kind !== "ready") return;
			if (!busy()) return void installNow();
			waitForIdle = true;
			input.onState(state);
		},
		cancelWait() {
			if (!waitForIdle) return;
			waitForIdle = false;
			input.onState(state);
		},
		/** The local chats changed: a waiting install goes ahead once none runs. */
		localChanged() {
			if (waitForIdle && state.kind === "ready" && !busy()) installNow();
			else if (state.kind === "ready") input.onState(state);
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
