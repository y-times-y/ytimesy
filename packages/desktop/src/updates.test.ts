import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { errorClassName } from "../../../src/domain/diagnostics-event.ts";
import {
	atLeast,
	CHECK_EVERY_MS,
	DOWNLOAD_PAGE,
	FAILED_CHECK_RETRY_MS,
	FAILED_DOWNLOAD_RETRY_MS,
	FIRST_CHECK_DELAY_MS,
	INSTALL_PAINT_MS,
	MINIMUM_VERSION,
	SNOOZE_MS,
	startUpdates,
	UPDATE_FEEDS,
	type UpdateState,
	updateFailureClass,
	updateMenuLabel,
	updatesEnabled,
} from "./updates";

function fakeUpdater() {
	const emitter = new EventEmitter();
	return Object.assign(emitter, {
		autoDownload: false,
		autoInstallOnAppQuit: false,
		allowPrerelease: true,
		allowDowngrade: false,
		setFeedURL: vi.fn(),
		checkForUpdates: vi.fn(async () => {
			emitter.emit("checking-for-update");
			return null;
		}),
		quitAndInstall: vi.fn(),
	});
}

it("updates only installed builds (an AppImage on Linux, never a .deb)", () => {
	expect(updatesEnabled({ packaged: false, env: {}, platform: "darwin" })).toBe(
		false,
	);
	expect(updatesEnabled({ packaged: true, env: {}, platform: "darwin" })).toBe(
		true,
	);
	expect(updatesEnabled({ packaged: true, env: {}, platform: "win32" })).toBe(
		true,
	);
	expect(updatesEnabled({ packaged: true, env: {}, platform: "linux" })).toBe(
		false,
	);
	expect(
		updatesEnabled({
			packaged: true,
			env: { APPIMAGE: "/x.AppImage" },
			platform: "linux",
		}),
	).toBe(true);
	expect(
		updatesEnabled({
			packaged: true,
			env: { YTIMESY_DISABLE_UPDATES: "1" },
			platform: "darwin",
		}),
	).toBe(false);
});

it("checks after launch and every few hours, downloads, and installs only when asked", () => {
	vi.useFakeTimers();
	const updater = fakeUpdater();
	const states: UpdateState[] = [];
	const report = vi.fn();
	const updates = startUpdates({
		updater: updater as never,
		onState: (state) => states.push(state),
		report,
	});
	expect(updater.autoDownload).toBe(true);
	expect(updater.autoInstallOnAppQuit).toBe(true);
	// The stable feed, authoritative (a rollback downgrades).
	expect(updater.allowDowngrade).toBe(true);
	expect(updater.setFeedURL).toHaveBeenCalledWith({
		provider: "generic",
		url: UPDATE_FEEDS.stable,
	});
	expect(updater.checkForUpdates).not.toHaveBeenCalled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	updater.emit("update-available", { version: "0.2.0" });
	expect(updateMenuLabel(updates.state())).toBe("Downloading 0.2.0…");
	updater.emit("update-downloaded", { version: "0.2.0" });
	expect(updateMenuLabel(updates.state())).toBe("Restart to Update (0.2.0)");
	expect(report).toHaveBeenCalledWith("update_ready");
	// Never installed by itself; a ready update is not checked again.
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	updates.menuAction();
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
	// Not silent, and the app starts again by itself.
	expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
	vi.useRealTimers();
});

it("keeps the menu saying Check for Updates after a failed check, and checks again from it", () => {
	vi.useFakeTimers();
	const updater = fakeUpdater();
	const report = vi.fn();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report,
	});
	updater.emit("error", new Error("feed unreachable"));
	expect(report).toHaveBeenCalledWith("update_failed", "UpdateCheckError");
	// A failed background check is not shown in the menu (a manual one says so
	// in its own dialog, manualCheckResult).
	expect(updateMenuLabel(updates.state())).toBe("Check for Updates…");
	expect(updates.view()).toEqual({ kind: "failed" });
	updates.menuAction();
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.useRealTimers();
});

it("treats a channel with no published feed as nothing newer, not as a failure", () => {
	vi.useFakeTimers();
	const updater = fakeUpdater();
	const report = vi.fn();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report,
	});
	const noFeed = Object.assign(
		new Error(
			'Cannot find channel "latest-mac.yml" update info: HttpError: 404',
		),
		{ code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" },
	);
	updater.emit("error", noFeed);
	expect(updates.view()).toEqual({ kind: "current" });
	expect(report).not.toHaveBeenCalled();
	expect(updateMenuLabel(updates.state())).toBe("Check for Updates…");
	vi.useRealTimers();
});

it("never goes below the minimum version, whatever the feed says", () => {
	const updater = fakeUpdater() as ReturnType<typeof fakeUpdater> & {
		isUpdateSupported?: (info: { version: string }) => boolean;
	};
	startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
	});
	expect(updater.isUpdateSupported?.({ version: MINIMUM_VERSION })).toBe(true);
	expect(updater.isUpdateSupported?.({ version: "0.0.9" })).toBe(false);
	expect(atLeast("0.2.0-beta.1", "0.2.0")).toBe(true);
	expect(atLeast("0.10.0", "0.9.9")).toBe(true);
	expect(atLeast("1.0.0", "1.0.1")).toBe(false);
});

it("moves to another channel's feed and checks it at once", () => {
	vi.useFakeTimers();
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		channel: "beta",
		onState: () => {},
		report: vi.fn(),
	});
	expect(updater.setFeedURL).toHaveBeenLastCalledWith({
		provider: "generic",
		url: UPDATE_FEEDS.beta,
	});
	updates.setChannel("stable");
	expect(updater.setFeedURL).toHaveBeenLastCalledWith({
		provider: "generic",
		url: UPDATE_FEEDS.stable,
	});
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.useRealTimers();
});

function ready(over: Partial<Parameters<typeof startUpdates>[0]> = {}) {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
	const updater = fakeUpdater();
	let saved: { version: string; until: number } | null = null;
	const busy = { value: false };
	const onState = vi.fn();
	const updates = startUpdates({
		updater: updater as never,
		onState,
		report: vi.fn(),
		currentVersion: "0.5.0",
		snooze: { read: () => saved, write: (next) => (saved = next) },
		localBusy: () => busy.value,
		...over,
	});
	updater.emit("update-downloaded", { version: "0.6.0" });
	return { updater, updates, busy, onState, saved: () => saved };
}

it("Restart to update quits, installs and restarts by itself", () => {
	const { updater, updates } = ready();
	expect(updates.view()).toMatchObject({
		kind: "ready",
		version: "0.6.0",
		forced: false,
		snoozed: false,
		chatRunning: false,
	});
	expect(updates.install()).toBe("installing");
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
	vi.useRealTimers();
});

it("Remind me later snoozes for four hours, survives a relaunch, then asks again", () => {
	const first = ready();
	first.updates.remindLater();
	expect(first.updates.view()).toMatchObject({ kind: "ready", snoozed: true });
	expect(first.saved()).toEqual({
		version: "0.6.0",
		until: Date.now() + SNOOZE_MS,
	});
	expect(SNOOZE_MS).toBe(4 * 60 * 60 * 1000);
	// The snooze ending tells the page, which asks again.
	first.onState.mockClear();
	vi.advanceTimersByTime(SNOOZE_MS + 1);
	expect(first.onState).toHaveBeenCalled();
	expect(first.updates.view()).toMatchObject({ snoozed: false });
	// A relaunch inside the snooze: the same version stays quiet.
	const saved = { version: "0.6.0", until: Date.now() + 1000 };
	const relaunch = ready({ snooze: { read: () => saved, write: () => {} } });
	expect(relaunch.updates.view()).toMatchObject({ snoozed: true });
	// A newer version is a new question.
	relaunch.updater.emit("update-downloaded", { version: "0.7.0" });
	expect(relaunch.updates.view()).toMatchObject({ snoozed: false });
	vi.useRealTimers();
});

it("a snoozed update still installs when the app quits", () => {
	const { updater, updates } = ready();
	updates.remindLater();
	expect(updater.autoInstallOnAppQuit).toBe(true);
	vi.useRealTimers();
});

it("a running local chat is not cut off: wait, then install when it ends", () => {
	const { updater, updates, busy } = ready();
	busy.value = true;
	expect(updates.view()).toMatchObject({ chatRunning: true });
	expect(updates.install()).toBe("busy");
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	updates.installWhenIdle();
	expect(updates.view()).toMatchObject({ installWhenIdle: true });
	updates.localChanged();
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	busy.value = false;
	updates.localChanged();
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
	expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
	vi.useRealTimers();
});

it("cancelling the wait keeps the chat's turn and installs nothing", () => {
	const { updater, updates, busy } = ready();
	busy.value = true;
	updates.installWhenIdle();
	updates.cancelWait();
	busy.value = false;
	updates.localChanged();
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	expect(updates.view()).toMatchObject({ installWhenIdle: false });
	vi.useRealTimers();
});

it("below the minimum version Remind me later does nothing", () => {
	const { updates, saved } = ready({ currentVersion: "0.0.9" });
	expect(updates.view()).toMatchObject({ forced: true, snoozed: false });
	updates.remindLater();
	expect(saved()).toBeNull();
	expect(updates.view()).toMatchObject({ forced: true, snoozed: false });
	vi.useRealTimers();
});

it("a manual check ends in up to date, and a failure stays quiet", () => {
	vi.useFakeTimers();
	const updater = fakeUpdater();
	const report = vi.fn();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report,
		currentVersion: "0.5.0",
	});
	updates.checkNow();
	updater.emit("update-not-available", {});
	expect(updates.view()).toEqual({ kind: "current" });
	// The next interval checks again, whatever the last result was.
	updater.emit("error", new Error("offline"));
	expect(updates.view()).toEqual({ kind: "failed" });
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	// The manual check, the first check after launch, the retry of the failure
	// and the interval's.
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(4);
	vi.useRealTimers();
});

it("tells the app once when an update has downloaded, and never for a failed or absent one", () => {
	const updater = fakeUpdater();
	const notifyReady = vi.fn();
	startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		notifyReady,
	});
	updater.emit("update-available", { version: "0.2.0" });
	updater.emit("error", new Error("offline"));
	expect(notifyReady).not.toHaveBeenCalled();
	updater.emit("update-downloaded", { version: "0.2.0" });
	expect(notifyReady).toHaveBeenCalledTimes(1);
	expect(notifyReady).toHaveBeenCalledWith("0.2.0");
});

it("sends a build that cannot install updates to the download page, not to the web app's front door", () => {
	// ytimesy.com opens the web app for a signed-in person: no download there.
	expect(DOWNLOAD_PAGE).toBe("https://ytimesy.com/download");
});

// ---- the check schedule ------------------------------------------------------------------------

function scheduled(extra: Record<string, unknown> = {}) {
	vi.useFakeTimers();
	const updater = fakeUpdater();
	const states: UpdateState[] = [];
	const report = vi.fn();
	let wake = () => {};
	const updates = startUpdates({
		updater: updater as never,
		onState: (state) => states.push(state),
		report,
		onResume: (fn) => {
			wake = fn;
		},
		...extra,
	});
	return { updater, states, report, updates, wake: () => wake() };
}

it("schedule: the first check is 15 seconds after launch and the poll is every hour", () => {
	expect(FIRST_CHECK_DELAY_MS).toBe(15_000);
	expect(CHECK_EVERY_MS).toBe(3_600_000);
	const { updater } = scheduled();
	vi.advanceTimersByTime(14_999);
	expect(updater.checkForUpdates).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(CHECK_EVERY_MS - 15_000);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
	vi.useRealTimers();
});

it("schedule: a wake from sleep checks 15 seconds later, and repeated wakes make one check", () => {
	const { updater, wake } = scheduled({
		firstCheckDelayMs: 10 * CHECK_EVERY_MS,
	});
	wake();
	vi.advanceTimersByTime(5_000);
	wake();
	wake();
	vi.advanceTimersByTime(9_999);
	expect(updater.checkForUpdates).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	// Later wakes start a new pending check.
	updater.emit("update-not-available", {});
	wake();
	vi.advanceTimersByTime(15_000);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	vi.useRealTimers();
});

it("schedule: a failed check is tried once more after two minutes, and the hourly poll goes on", () => {
	const { updater, report } = scheduled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	updater.emit("error", new Error("offline"));
	expect(report).toHaveBeenCalledWith("update_failed", "UpdateCheckError");
	vi.advanceTimersByTime(2 * 60 * 1000 - 1);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(1);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	// The hourly poll is still on its own clock.
	updater.emit("update-not-available", {});
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	expect(updater.checkForUpdates.mock.calls.length).toBeGreaterThanOrEqual(3);
	vi.useRealTimers();
});

it("schedule: a failed check does not retry more than once per failure window", () => {
	const { updater } = scheduled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	updater.emit("error", new Error("offline"));
	vi.advanceTimersByTime(FAILED_CHECK_RETRY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	// The retry fails too: no third try for two more minutes, or ten.
	updater.emit("error", new Error("offline"));
	vi.advanceTimersByTime(10 * 60 * 1000);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	// The next poll opens a new window: its failure retries once again.
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	const before = updater.checkForUpdates.mock.calls.length;
	updater.emit("error", new Error("offline"));
	vi.advanceTimersByTime(FAILED_CHECK_RETRY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(before + 1);
	vi.useRealTimers();
});

it("schedule: a missing channel file is nothing newer and is not retried", () => {
	const { updater } = scheduled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	updater.emit(
		"error",
		Object.assign(new Error("404"), {
			code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
		}),
	);
	vi.advanceTimersByTime(FAILED_CHECK_RETRY_MS * 2);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.useRealTimers();
});

it("schedule: a failed download shows failed once and is tried again after a day, not at the hourly polls before", () => {
	const { updater, states, report } = scheduled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	updater.emit("update-available", { version: "0.2.0" });
	updater.emit("error", new Error("connection reset"));
	expect(states.filter((s) => s.kind === "failed")).toHaveLength(1);
	expect(report).toHaveBeenCalledTimes(1);
	// No quick check retry for a download, and the polls of the day stay quiet.
	vi.advanceTimersByTime(FAILED_CHECK_RETRY_MS * 2);
	vi.advanceTimersByTime(
		FAILED_DOWNLOAD_RETRY_MS - FAILED_CHECK_RETRY_MS * 2 - 1,
	);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(1);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	// The retry fails again: no second "failed" in the page, and one more day of quiet.
	updater.emit("update-available", { version: "0.2.0" });
	updater.emit("error", new Error("connection reset"));
	expect(states.filter((s) => s.kind === "failed")).toHaveLength(1);
	expect(report).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(FAILED_DOWNLOAD_RETRY_MS - 1);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	vi.advanceTimersByTime(1);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
	vi.useRealTimers();
});

it("schedule: the poll after a day's wait also retries a failed download, and a manual check never waits", () => {
	const { updater, updates } = scheduled({
		failedDownloadRetryMs: 90 * 60 * 1000,
	});
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	updater.emit("update-available", { version: "0.2.0" });
	updater.emit("error", new Error("connection reset"));
	// The poll inside the wait does nothing, a manual check asks at once.
	vi.advanceTimersByTime(CHECK_EVERY_MS - FIRST_CHECK_DELAY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	updates.menuAction();
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	vi.useRealTimers();
});

it("schedule: nothing checks while an update is downloading, ready or manual", () => {
	const { updater, wake } = scheduled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	updater.emit("update-available", { version: "0.2.0" });
	wake();
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	updater.emit("update-downloaded", { version: "0.2.0" });
	wake();
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.useRealTimers();
});

it("schedule: hourly polls inside the 24 hour window make no download attempt, and the first time after it retries exactly once", () => {
	const { updater, states } = scheduled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	updater.emit("update-available", { version: "0.2.0" });
	updater.emit("error", new Error("connection reset"));
	expect(states.filter((s) => s.kind === "failed")).toHaveLength(1);
	// 23 hourly polls fall inside the window: zero attempts.
	vi.advanceTimersByTime(FAILED_DOWNLOAD_RETRY_MS - 60 * 60 * 1000);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	// Past the window (the timer and the poll land together): one retry, not two.
	vi.advanceTimersByTime(60 * 60 * 1000 + 1_000);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	updater.emit("update-not-available", {});
	// The normal hourly polls are back.
	vi.advanceTimersByTime(CHECK_EVERY_MS);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
	vi.useRealTimers();
});

it("schedule: a manual check inside the 24 hour window still asks", () => {
	const { updater, updates } = scheduled();
	vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
	updater.emit("update-available", { version: "0.2.0" });
	updater.emit("error", new Error("connection reset"));
	vi.advanceTimersByTime(5 * 60 * 60 * 1000);
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	updates.menuAction();
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
	vi.useRealTimers();
});

it("says why an update failed, as a class name only", () => {
	const of = (message: string, code?: string) =>
		updateFailureClass(
			Object.assign(new Error(message), code ? { code } : {}),
			"download",
		);
	expect(of("Cannot update while running on a read-only volume")).toBe(
		"UpdateReadOnlyFolderError",
	);
	expect(of("net::ERR_INTERNET_DISCONNECTED")).toBe("UpdateOfflineError");
	expect(of("getaddrinfo ENOTFOUND github.com")).toBe("UpdateOfflineError");
	expect(of("no space left on device", "ENOSPC")).toBe("UpdateDiskFullError");
	expect(of("sha512 checksum mismatch")).toBe("UpdateChecksumError");
	expect(of("the native updater did not answer")).toBe(
		"UpdateNotPreparedError",
	);
	expect(of("something about /Users/ada/secret")).toBe("UpdateDownloadError");
	expect(updateFailureClass(undefined, "check")).toBe("UpdateCheckError");
	// Analytics keeps only names of this shape.
	for (const name of ["UpdateReadOnlyFolderError", "UpdateNotPreparedError"])
		expect(errorClassName.safeParse(name).success).toBe(true);
});
