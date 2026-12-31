/**
 * Auto-update (electron-updater): installed builds look at their channel's
 * feed (stable or beta, docs/desktop-release.md) shortly after launch, every
 * hour and when the computer wakes from sleep (a failed check is tried once
 * more after two minutes, a failed download after a day), and download what it names in the background. A
 * downloaded update is offered once ("Restart to update" / "Remind me later",
 * the page's prompt); restarting says "Updating…", quits, installs and starts the
 * new version by itself. On a Mac it is offered only once the system's own
 * updater has fetched and checked it (onStaged), so the restart waits for nothing. Remind me later snoozes it (SNOOZE_MS, saved, so a relaunch does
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
import {
	atLeast,
	type DesktopVersionPolicy,
	requiredDesktopUpdate,
	shownDesktopVersion,
} from "../../../src/domain/desktop-version.ts";

export { atLeast };

export type UpdateChannel = "stable" | "beta";

/**
 * No feed takes an app below this version, a rollback included: raise it
 * when a release fixes a security problem, so a rolled-back or tampered feed
 * cannot bring the problem back. An app below it cannot put the update off.
 */
export const MINIMUM_VERSION = "0.1.0";

/**
 * Each channel's feed: a GitHub release that only holds the latest*.yml of
 * the version promoted to it (their URLs point at that version's release).
 */
export const UPDATE_FEEDS: Record<UpdateChannel, string> = {
	stable:
		"https://github.com/y-times-y/ytimesy/releases/download/desktop-stable",
	beta: "https://github.com/y-times-y/ytimesy/releases/download/desktop-beta",
};

/**
 * Where a person gets a new version by hand: an unsigned macOS build cannot
 * install updates (macOS accepts only signed ones), so it only says one is out.
 */
export const DOWNLOAD_PAGE = "https://ytimesy.com/download";

/**
 * Why an update failed, as a class name (never the message: it can hold a
 * path). The updater's own errors are all plain "Error".
 */
export function updateFailureClass(
	error: Error | undefined,
	step: "check" | "download",
) {
	const text = `${(error as { code?: string } | undefined)?.code ?? ""} ${error?.message ?? ""}`;
	if (/read-only volume/i.test(text)) return "UpdateReadOnlyFolderError";
	if (
		/ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK|CONNECTION|TIMED_OUT|ADDRESS)|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN/.test(
			text,
		)
	)
		return "UpdateOfflineError";
	if (/ENOSPC|no space left/i.test(text)) return "UpdateDiskFullError";
	if (/native updater did not answer/.test(text))
		return "UpdateNotPreparedError";
	if (/code signature|not signed/i.test(text)) return "UpdateSignatureError";
	if (/checksum/i.test(text)) return "UpdateChecksumError";
	return step === "download" ? "UpdateDownloadError" : "UpdateCheckError";
}

export const FIRST_CHECK_DELAY_MS = 15_000;
export const CHECK_EVERY_MS = 60 * 60 * 1000;
/** A Mac that wakes from sleep checks this long after (the network needs a moment). */
export const RESUME_CHECK_DELAY_MS = 15_000;
/** A failed check is tried once more this long after. */
export const FAILED_CHECK_RETRY_MS = 2 * 60 * 1000;
/** A failed download is tried again this long after. */
export const FAILED_DOWNLOAD_RETRY_MS = 24 * 60 * 60 * 1000;
/**
 * macOS: how long the native updater may take to fetch, unpack and check a
 * downloaded update. After that it counts as a failed download.
 */
export const STAGING_GIVE_UP_MS = 5 * 60 * 1000;
/** Between "Updating…" and the quit: enough for the page to draw it. */
export const INSTALL_PAINT_MS = 150;
/** An app still here this long after it asked to quit offers the update again. */
export const INSTALL_GIVE_UP_MS = 60 * 1000;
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
	/** Restarting into it now. */
	| { readonly kind: "installing"; readonly version: string }
	/** A new version exists but this build cannot install it (unsigned on macOS): download it. */
	| { readonly kind: "manual"; readonly version: string }
	| { readonly kind: "failed"; readonly message: string };

/** What the menu says about updates, from the updater's state. */
export function updateMenuLabel(
	state: UpdateState,
	channel: UpdateChannel = "stable",
) {
	const shown =
		"version" in state ? shownDesktopVersion(state.version, channel) : "";
	switch (state.kind) {
		case "ready":
			return `Restart to Update: ${shown}`;
		case "manual":
			return `Version ${shown} Is Available…`;
		case "downloading":
			return `Downloading ${shown}…`;
		case "installing":
			return "Updating…";
		case "checking":
			return "Checking for Updates…";
		// A failed check is not shown here: the person who pressed the item is told
		// by its own dialog (manualCheckResult), and a background failure is noise.
		default:
			return "Check for Updates…";
	}
}

/**
 * What a manual "Check for Updates…" says once it has an answer: the person
 * pressed it, so "nothing new" and a failure are said out loud. A found update
 * is shown by the update note itself (null here), and a check still running
 * says nothing yet.
 */
export function manualCheckResult(
	state: UpdateState,
	version: string,
): { readonly message: string; readonly detail: string } | null {
	switch (state.kind) {
		case "current":
			return {
				message: "ytimesy is up to date.",
				detail: `Version ${version}.`,
			};
		case "failed":
			return {
				message: "Could not check for updates.",
				detail: "Check your connection and try again.",
			};
		default:
			return null;
	}
}

/**
 * Whether a macOS feed has a zip this app can become. electron-updater gives
 * Apple silicon the x64 zip when the feed names no arm64 one; that app would
 * run translated for ever after, so such a feed is no update.
 */
export function macFeedFits(
	files: readonly { readonly url: string }[] | undefined,
	arch: string,
) {
	const zips = (files ?? []).filter((file) => file.url.endsWith(".zip"));
	if (!zips.length) return true;
	const other = arch === "arm64" ? "-mac-x64.zip" : "-mac-arm64.zip";
	return zips.some((file) => !file.url.endsWith(other));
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
	readonly report: (
		name: "update_ready" | "update_failed",
		errorClass?: string,
	) => void;
	/** Called once with the version when an update has downloaded (the app's native notification). */
	readonly notifyReady?: (version: string) => void;
	/**
	 * macOS: registers what runs when the native updater has the downloaded
	 * update (Electron's autoUpdater "update-downloaded"). Without it a
	 * downloaded update is ready at once.
	 */
	readonly onStaged?: (staged: () => void) => void;
	readonly platform?: NodeJS.Platform;
	readonly arch?: string;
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
	/**
	 * False for a build that cannot install updates (macOS accepts only signed
	 * ones): it still looks at the feed, but only says a new version exists.
	 */
	readonly installable?: boolean;
	/** Opens the place to download a new version by hand (the website). */
	readonly openDownload?: () => void;
	/**
	 * The server's version policy (the oldest supported app, /api/version);
	 * asked with every check. null (unreachable, unreadable): no change, so
	 * a down server never locks anyone out.
	 */
	readonly versionPolicy?: () => Promise<DesktopVersionPolicy | null>;
	readonly firstCheckDelayMs?: number;
	/** Shorter waits for a driven run (the defaults above are the product's). */
	readonly checkEveryMs?: number;
	readonly resumeCheckDelayMs?: number;
	readonly failedCheckRetryMs?: number;
	readonly failedDownloadRetryMs?: number;
	/**
	 * Registers what runs when the computer wakes from sleep (Electron's
	 * powerMonitor "resume"); injected so a test can fire it.
	 */
	readonly onResume?: (wake: () => void) => void;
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
	const installable = input.installable !== false;
	const downloadRetryMs =
		input.failedDownloadRetryMs ?? FAILED_DOWNLOAD_RETRY_MS;
	const current = input.currentVersion ?? MINIMUM_VERSION;
	let channel: UpdateChannel = input.channel ?? "stable";
	/** Set while the server says this app is below the oldest supported version. */
	let required: { minimum: string; latest: string } | null = null;
	let state: UpdateState = { kind: "idle" };
	let waitForIdle = false;
	let snooze: Snooze | null = input.snooze?.read() ?? null;
	let snoozeTimer: ReturnType<typeof setTimeout> | undefined;
	const snoozed = () =>
		!forced &&
		!required &&
		(state.kind === "ready" || state.kind === "manual") &&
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
	/** Downloaded, and not yet with the native updater. */
	let staging: string | null = null;
	let stagingTimer: ReturnType<typeof setTimeout> | undefined;
	let installTimer: ReturnType<typeof setTimeout> | undefined;
	/** Back to the offer: the quit was refused, or never happened. */
	const installStopped = () => {
		if (state.kind !== "installing") return;
		clearTimeout(installTimer);
		set({ kind: "ready", version: state.version });
	};
	/** Says "Updating…", gives the page a moment to draw it, then quits. */
	const installNow = () => {
		if (state.kind !== "ready") return;
		set({ kind: "installing", version: state.version });
		clearTimeout(installTimer);
		installTimer = timers.setTimeout(() => {
			if (state.kind !== "installing") return;
			if (busy()) {
				// A chat started in that moment: it is not cut off.
				installStopped();
				waitForIdle = true;
				input.onState(state);
				return;
			}
			installTimer = timers.setTimeout(installStopped, INSTALL_GIVE_UP_MS);
			(installTimer as { unref?: () => void }).unref?.();
			// Not silent; the new version starts again by itself.
			updater.quitAndInstall(false, true);
		}, INSTALL_PAINT_MS);
	};
	// An unsigned build cannot install on macOS: it only learns that a new
	// version exists (the "manual" state) and sends the person to download it.
	updater.autoDownload = installable;
	updater.autoInstallOnAppQuit = installable;
	// The channel's feed decides the version, an older one too (a rollback,
	// or leaving beta for stable).
	updater.allowDowngrade = true;
	updater.isUpdateSupported = (info) =>
		atLeast(info.version, MINIMUM_VERSION) &&
		(input.platform !== "darwin" ||
			macFeedFits(info.files, input.arch ?? process.arch));
	updater.allowPrerelease = false;
	updater.setFeedURL({
		provider: "generic",
		url: input.feedUrl ?? UPDATE_FEEDS[input.channel ?? "stable"],
	});
	// A failed check is tried once more soon (retryUsed: not again before the
	// next scheduled check); a failed download waits a day, and scheduled checks
	// do not start it again before then.
	let retryUsed = false;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let downloadRetryAt = 0;
	let downloadFailedShown = false;
	let downloadRetryTimer: ReturnType<typeof setTimeout> | undefined;
	let resumeTimer: ReturnType<typeof setTimeout> | undefined;
	const okay = () => {
		retryUsed = false;
		clearTimeout(retryTimer);
		retryTimer = undefined;
	};
	updater.on("checking-for-update", () => set({ kind: "checking" }));
	updater.on("update-available", (info) => {
		okay();
		set(
			installable
				? { kind: "downloading", version: info.version }
				: { kind: "manual", version: info.version },
		);
	});
	updater.on("update-not-available", () => {
		okay();
		set({ kind: "current" });
	});
	const offer = (version: string) => {
		staging = null;
		clearTimeout(stagingTimer);
		downloadRetryAt = 0;
		downloadFailedShown = false;
		clearTimeout(downloadRetryTimer);
		set({ kind: "ready", version });
		input.report("update_ready");
		input.notifyReady?.(version);
	};
	updater.on("update-downloaded", (info) => {
		okay();
		if (!input.onStaged) return offer(info.version);
		staging = info.version;
		if (state.kind !== "downloading")
			set({ kind: "downloading", version: info.version });
		clearTimeout(stagingTimer);
		stagingTimer = timers.setTimeout(() => {
			if (state.kind === "downloading")
				failed(new Error("the native updater did not answer"));
		}, STAGING_GIVE_UP_MS);
		(stagingTimer as { unref?: () => void }).unref?.();
	});
	input.onStaged?.(() => {
		if (staging) offer(staging);
	});
	// Quiet: reported, and a manual check says so in its own dialog; the next
	// interval tries again. A channel with no feed published yet (electron-updater
	// answers 404 as ERR_UPDATER_CHANNEL_FILE_NOT_FOUND) has nothing newer to
	// offer: that is "up to date", not a failure, and not reported.
	const failed = (error: Error | undefined) => {
		clearTimeout(stagingTimer);
		if (
			(error as { code?: string } | undefined)?.code ===
			"ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"
		) {
			okay();
			set({ kind: "current" });
			return;
		}
		if (state.kind === "downloading") {
			// A failed download: once in the page, then a day's quiet.
			const again = downloadFailedShown;
			downloadFailedShown = true;
			downloadRetryAt = Date.now() + downloadRetryMs;
			clearTimeout(downloadRetryTimer);
			downloadRetryTimer = timers.setTimeout(
				() => void runCheck(),
				downloadRetryMs,
			);
			(downloadRetryTimer as { unref?: () => void }).unref?.();
			if (again) {
				// Already shown: the state leaves "downloading" without a new event.
				state = { kind: "failed", message: error?.message ?? "update failed" };
				return;
			}
		} else if (!retryUsed && !retryTimer) {
			retryTimer = timers.setTimeout(() => {
				retryTimer = undefined;
				retryUsed = true;
				void runCheck();
			}, input.failedCheckRetryMs ?? FAILED_CHECK_RETRY_MS);
			(retryTimer as { unref?: () => void }).unref?.();
		}
		const step = state.kind === "downloading" ? "download" : "check";
		set({ kind: "failed", message: error?.message ?? "update failed" });
		input.report("update_failed", updateFailureClass(error, step));
	};
	// A native failure arrives twice: forwarded, then from the download it ends.
	let lastError: unknown;
	updater.on("error", (error) => {
		if (error && error === lastError) return;
		lastError = error;
		failed(error);
	});
	/** Asks the server which app versions it still supports (fail open). */
	const checkPolicy = async () => {
		const policy = await input.versionPolicy?.().catch(() => null);
		if (!policy) return;
		const next = requiredDesktopUpdate(current, policy, channel);
		if (JSON.stringify(next) === JSON.stringify(required)) return;
		required = next;
		armSnoozeTimer();
		input.onState(state);
	};
	/** Asks the feed now; `scheduled` checks keep quiet while a failed download waits. */
	const runCheck = (scheduled = false) => {
		void checkPolicy();
		if (
			state.kind === "ready" ||
			state.kind === "installing" ||
			state.kind === "downloading" ||
			state.kind === "manual"
		)
			return;
		if (scheduled && downloadRetryAt > Date.now()) return;
		if (downloadRetryAt <= Date.now()) downloadRetryAt = 0;
		void updater.checkForUpdates().catch(() => undefined);
	};
	const check = () => runCheck();
	/** First check, hourly poll and wake: each starts a new failure window. */
	const scheduledCheck = () => {
		retryUsed = false;
		runCheck(true);
	};
	const first = timers.setTimeout(
		scheduledCheck,
		input.firstCheckDelayMs ?? FIRST_CHECK_DELAY_MS,
	);
	const every = timers.setInterval(
		scheduledCheck,
		input.checkEveryMs ?? CHECK_EVERY_MS,
	);
	// Repeated wakes make one pending check.
	input.onResume?.(() => {
		if (resumeTimer) return;
		resumeTimer = timers.setTimeout(() => {
			resumeTimer = undefined;
			scheduledCheck();
		}, input.resumeCheckDelayMs ?? RESUME_CHECK_DELAY_MS);
		(resumeTimer as { unref?: () => void }).unref?.();
	});
	// The server's minimum is asked at start too, not only with the first feed check.
	void checkPolicy();
	(first as { unref?: () => void }).unref?.();
	(every as { unref?: () => void }).unref?.();
	return {
		state: () => state,
		/** The state as the page sees it (no message text). */
		view(): AppUpdateView {
			if (state.kind === "installing") return state;
			if (required)
				return {
					kind: "required",
					version:
						state.kind === "manual" || state.kind === "ready"
							? state.version
							: required.latest,
					minimum: required.minimum,
					ready: state.kind === "ready",
					downloading: state.kind === "downloading",
					manual: !installable || state.kind === "manual",
					chatRunning: busy(),
					installWhenIdle: waitForIdle,
				};
			if (state.kind === "failed") return { kind: "failed" };
			if (state.kind === "manual")
				return { kind: "manual", version: state.version, snoozed: snoozed() };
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
			if (state.kind === "manual") input.openDownload?.();
			else if (state.kind === "ready") this.installWhenIdle();
			else check();
		},
		/** "Restart to update": never while a local chat runs ("busy": ask first). */
		install(): "installing" | "busy" | "none" {
			if (state.kind === "manual" || (!installable && required)) {
				input.openDownload?.();
				return "none";
			}
			if (state.kind === "installing") return "installing";
			// A required update that is not downloaded yet: start it.
			if (required && state.kind !== "ready") {
				check();
				return "none";
			}
			if (state.kind !== "ready") return "none";
			if (busy()) return "busy";
			installNow();
			return "installing";
		},
		/** "Remind me later": quiet for SNOOZE_MS (never below the minimum version). */
		remindLater() {
			if (
				(state.kind !== "ready" && state.kind !== "manual") ||
				forced ||
				required
			)
				return;
			snooze = { version: state.version, until: Date.now() + SNOOZE_MS };
			input.snooze?.write(snooze);
			armSnoozeTimer();
			input.onState(state);
		},
		/** The quit was refused (unsaved edits): the page is given back at once. */
		installStopped,
		/** "Update when it finishes": installs when the last local chat ends. */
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
		setChannel(next: UpdateChannel) {
			channel = next;
			staging = null;
			clearTimeout(stagingTimer);
			updater.setFeedURL({ provider: "generic", url: UPDATE_FEEDS[next] });
			set({ kind: "idle" });
			check();
		},
		/** Now, not at the next timer (a version that does not start well). */
		checkNow: check,
	};
}
