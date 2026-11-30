import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import {
	CHECK_EVERY_MS,
	FIRST_CHECK_DELAY_MS,
	startUpdates,
	UPDATE_FEEDS,
	type UpdateState,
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
	expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
	vi.useRealTimers();
});

it("says so when an update fails, and checks again from the menu", () => {
	vi.useFakeTimers();
	const updater = fakeUpdater();
	const report = vi.fn();
	const updates = startUpdates({
		updater: updater as never,
		onState: () => {},
		report,
	});
	updater.emit("error", new Error("feed unreachable"));
	expect(report).toHaveBeenCalledWith("update_failed");
	expect(updateMenuLabel(updates.state())).toBe("Check for Updates…");
	updates.menuAction();
	expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
	vi.useRealTimers();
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
