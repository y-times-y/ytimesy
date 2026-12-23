import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopVersionPolicy } from "../../../src/domain/desktop-version.ts";
import {
	CHECK_EVERY_MS,
	INSTALL_PAINT_MS,
	MINIMUM_VERSION,
	startUpdates,
	UPDATE_FEEDS,
	updateMenuLabel,
} from "./updates";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fakeUpdater() {
	const emitter = new EventEmitter();
	return Object.assign(emitter, {
		autoDownload: false,
		autoInstallOnAppQuit: false,
		allowPrerelease: true,
		allowDowngrade: false,
		isUpdateSupported: undefined as
			| ((info: { version: string }) => boolean)
			| undefined,
		setFeedURL: vi.fn(),
		checkForUpdates: vi.fn(async () => {
			emitter.emit("checking-for-update");
			return null;
		}),
		quitAndInstall: vi.fn(),
	});
}

const NONE: DesktopVersionPolicy = {
	minDesktopVersion: null,
	latestStable: null,
	latestBeta: null,
};
const flush = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
};

// Rollback: the channel's feed is the truth, an older version included.
it("a rollback to an older supported version downloads and is offered like any update", () => {
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.3.0",
	});
	expect(updater.allowDowngrade).toBe(true);
	expect(updater.isUpdateSupported?.({ version: "0.2.0" })).toBe(true);
	// Below the minimum even a rollback is refused.
	expect(updater.isUpdateSupported?.({ version: "0.0.1" })).toBe(false);
	updater.emit("update-available", { version: "0.2.0" });
	updater.emit("update-downloaded", { version: "0.2.0" });
	expect(updates.view()).toMatchObject({ kind: "ready", version: "0.2.0" });
	expect(MINIMUM_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});

// Staged rollout: electron-updater applies the feed's stagingPercentage; an
// app the feed holds back is simply up to date and never prompts.
it("an app held back by a staged rollout is up to date and sees no prompt", () => {
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.2.0",
	});
	updates.checkNow();
	updater.emit("update-not-available", {});
	expect(updates.view()).toEqual({ kind: "current" });
	expect(updater.setFeedURL).toHaveBeenCalledWith({
		provider: "generic",
		url: UPDATE_FEEDS.stable,
	});
	// Staging is the feed's own: nothing here asks for a percentage or pre-releases.
	expect(updater.allowPrerelease).toBe(false);
});

it("switching channel uses that channel's feed and its latest version", async () => {
	const updater = fakeUpdater();
	const policy = {
		minDesktopVersion: "0.5.0",
		latestStable: "0.5.1",
		latestBeta: "0.6.0-beta.1",
	};
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.4.0",
		versionPolicy: async () => policy,
	});
	await flush();
	expect(updates.view()).toMatchObject({ kind: "required", version: "0.5.1" });
	updates.setChannel("beta");
	expect(updater.setFeedURL).toHaveBeenLastCalledWith({
		provider: "generic",
		url: UPDATE_FEEDS.beta,
	});
	await flush();
	expect(updates.view()).toMatchObject({
		kind: "required",
		version: "0.6.0-beta.1",
	});
});

// An unsigned macOS build cannot install: say so, never fail silently.
it("an unsigned build only learns a new version exists and sends the person to download it", () => {
	const openDownload = vi.fn();
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.2.0",
		installable: false,
		openDownload,
	});
	expect(updater.autoDownload).toBe(false);
	expect(updater.autoInstallOnAppQuit).toBe(false);
	updater.emit("update-available", { version: "0.3.0" });
	expect(updates.view()).toEqual({
		kind: "manual",
		version: "0.3.0",
		snoozed: false,
	});
	expect(updateMenuLabel(updates.state())).toBe("Version 0.3.0 Is Available…");
	// The menu item and "Download" both open the download page; nothing installs.
	updates.menuAction();
	expect(updates.install()).toBe("none");
	expect(openDownload).toHaveBeenCalledTimes(2);
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
});

it("an unsigned build's note can be put off, and comes back for the next version", () => {
	vi.useFakeTimers();
	let saved: { version: string; until: number } | null = null;
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.2.0",
		installable: false,
		snooze: { read: () => saved, write: (value) => (saved = value) },
	});
	updater.emit("update-available", { version: "0.3.0" });
	updates.remindLater();
	expect(updates.view()).toMatchObject({ kind: "manual", snoozed: true });
	updater.emit("update-available", { version: "0.4.0" });
	expect(updates.view()).toMatchObject({ kind: "manual", snoozed: false });
});

// The server's minimum: required means required, fail open otherwise.
it("below the server's minimum the app must update, and cannot put it off", async () => {
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.2.0",
		versionPolicy: async () => ({
			minDesktopVersion: "0.3.0",
			latestStable: "0.3.2",
			latestBeta: null,
		}),
	});
	await flush();
	expect(updates.view()).toEqual({
		kind: "required",
		version: "0.3.2",
		minimum: "0.3.0",
		ready: false,
		downloading: false,
		manual: false,
		chatRunning: false,
		installWhenIdle: false,
	});
	updates.remindLater();
	expect(updates.view().kind).toBe("required");
	// Update now with nothing downloaded yet starts the download.
	const before = updater.checkForUpdates.mock.calls.length;
	expect(updates.install()).toBe("none");
	expect(updater.checkForUpdates.mock.calls.length).toBeGreaterThan(before);
	updater.emit("update-available", { version: "0.3.2" });
	expect(updates.view()).toMatchObject({ kind: "required", downloading: true });
	updater.emit("update-downloaded", { version: "0.3.2" });
	expect(updates.view()).toMatchObject({ kind: "required", ready: true });
	expect(updates.install()).toBe("installing");
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
});

it("a required update never cuts off a running local chat: ask, wait, then install", async () => {
	let running = true;
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.2.0",
		localBusy: () => running,
		versionPolicy: async () => ({
			minDesktopVersion: "0.3.0",
			latestStable: "0.3.0",
			latestBeta: null,
		}),
	});
	await flush();
	updater.emit("update-downloaded", { version: "0.3.0" });
	expect(updates.install()).toBe("busy");
	updates.installWhenIdle();
	expect(updates.view()).toMatchObject({
		kind: "required",
		installWhenIdle: true,
	});
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	running = false;
	updates.localChanged();
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
});

it("an unreachable or unreadable policy changes nothing (fail open), and a lowered minimum releases the app", async () => {
	vi.useFakeTimers();
	let answer: DesktopVersionPolicy | null | "throws" = {
		minDesktopVersion: "0.3.0",
		latestStable: null,
		latestBeta: null,
	};
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.2.0",
		versionPolicy: async () => {
			if (answer === "throws") throw new Error("offline");
			return answer;
		},
	});
	await vi.advanceTimersByTimeAsync(0);
	expect(updates.view().kind).toBe("required");
	// Server down: still what it last said, never a lock-out from nothing.
	answer = "throws";
	await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
	expect(updates.view().kind).toBe("required");
	answer = null;
	await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
	expect(updates.view().kind).toBe("required");
	// The owner lowered the minimum: the app is released.
	answer = NONE;
	await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
	expect(updates.view().kind).not.toBe("required");
});

it("with no policy at all (the default) nobody is ever required to update", async () => {
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.0.5",
		versionPolicy: async () => NONE,
	});
	await flush();
	expect(updates.view().kind).not.toBe("required");
});

it("an unsigned build below the minimum is told to download, not left waiting", async () => {
	const openDownload = vi.fn();
	const updater = fakeUpdater();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report: vi.fn(),
		currentVersion: "0.2.0",
		installable: false,
		openDownload,
		versionPolicy: async () => ({
			minDesktopVersion: "0.3.0",
			latestStable: "0.3.0",
			latestBeta: null,
		}),
	});
	await flush();
	expect(updates.view()).toMatchObject({ kind: "required", manual: true });
	expect(updates.install()).toBe("none");
	expect(openDownload).toHaveBeenCalledTimes(1);
});
