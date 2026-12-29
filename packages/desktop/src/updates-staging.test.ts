import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	INSTALL_GIVE_UP_MS,
	INSTALL_PAINT_MS,
	STAGING_GIVE_UP_MS,
	startUpdates,
	type UpdateState,
	updateMenuLabel,
} from "./updates";

/**
 * On a Mac electron-updater says "update-downloaded" as soon as the zip is on
 * disk, before the system's own updater has fetched, unpacked and checked it
 * (MacUpdater.updateDownloaded). A restart asked for then waits with nothing on
 * screen, so "ready" is only said once the native updater has the update.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function mac(over: Partial<Parameters<typeof startUpdates>[0]> = {}) {
	const updater = Object.assign(new EventEmitter(), {
		autoDownload: false,
		autoInstallOnAppQuit: false,
		allowPrerelease: true,
		allowDowngrade: false,
		setFeedURL: vi.fn(),
		checkForUpdates: vi.fn(async () => null),
		quitAndInstall: vi.fn(),
	});
	let staged = () => {};
	const states: UpdateState[] = [];
	const notifyReady = vi.fn();
	const report = vi.fn();
	const busy = { value: false };
	const updates = startUpdates({
		updater: updater as never,
		onState: (state) => states.push(state),
		report,
		notifyReady,
		localBusy: () => busy.value,
		onStaged: (listener) => {
			staged = listener;
		},
		...over,
	});
	const download = () => {
		updater.emit("update-available", { version: "0.6.0" });
		updater.emit("update-downloaded", { version: "0.6.0" });
	};
	return {
		updater,
		updates,
		states,
		notifyReady,
		report,
		busy,
		download,
		staged: () => staged(),
	};
}

it("a downloaded update is offered only once the native updater has it", () => {
	const { updates, download, staged, notifyReady, updater } = mac();
	download();
	expect(updates.view()).toEqual({ kind: "downloading", version: "0.6.0" });
	expect(updateMenuLabel(updates.state())).toBe("Downloading 0.6.0…");
	expect(notifyReady).not.toHaveBeenCalled();
	expect(updates.install()).toBe("none");
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	staged();
	expect(updates.view()).toMatchObject({ kind: "ready", version: "0.6.0" });
	expect(notifyReady).toHaveBeenCalledTimes(1);
});

it("a native failure ends the wait as a failed download, once, and is tried again later", () => {
	const { updates, download, updater, states, report } = mac();
	download();
	// MacUpdater forwards the native error, then its own promise rejects with
	// the same error and AppUpdater sends it a second time.
	const error = new Error("Code signature did not pass validation");
	updater.emit("error", error);
	updater.emit("error", error);
	expect(updates.view()).toEqual({ kind: "failed" });
	expect(states.filter((state) => state.kind === "failed")).toHaveLength(1);
	expect(report.mock.calls).toEqual([
		["update_failed", "UpdateSignatureError"],
	]);
	vi.advanceTimersByTime(60 * 60 * 1000);
	expect(updater.checkForUpdates).not.toHaveBeenCalled();
	updates.checkNow();
	download();
	expect(updates.view()).toMatchObject({ kind: "downloading" });
});

it("a native updater that never answers does not leave it downloading for ever", () => {
	const { updates, download, staged } = mac();
	download();
	vi.advanceTimersByTime(STAGING_GIVE_UP_MS - 1);
	expect(updates.view()).toMatchObject({ kind: "downloading" });
	vi.advanceTimersByTime(1);
	expect(updates.view()).toEqual({ kind: "failed" });
	// Late, but there after all: offered.
	staged();
	expect(updates.view()).toMatchObject({ kind: "ready", version: "0.6.0" });
});

it("a native answer with nothing downloaded offers nothing", () => {
	const { updates, staged } = mac();
	staged();
	expect(updates.view()).toEqual({ kind: "idle" });
});

it("a required update is not ready before the native updater has it", async () => {
	const { updates, download, staged } = mac({
		currentVersion: "0.5.0",
		versionPolicy: async () => ({
			minDesktopVersion: "0.6.0",
			latestStable: "0.6.0",
			latestBeta: null,
		}),
	});
	await vi.advanceTimersByTimeAsync(0);
	download();
	expect(updates.view()).toMatchObject({
		kind: "required",
		ready: false,
		downloading: true,
	});
	staged();
	expect(updates.view()).toMatchObject({ kind: "required", ready: true });
});

it("shows Updating before it quits, from the page and from the menu", () => {
	for (const press of ["install", "menuAction"] as const) {
		const { updates, download, staged, states, updater } = mac();
		download();
		staged();
		updates[press]();
		expect(states.at(-1)).toEqual({ kind: "installing", version: "0.6.0" });
		expect(updates.view()).toEqual({ kind: "installing", version: "0.6.0" });
		expect(updater.quitAndInstall).not.toHaveBeenCalled();
		vi.advanceTimersByTime(INSTALL_PAINT_MS);
		expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
		expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
		// A second press while it quits asks nothing more.
		updates[press]();
		vi.advanceTimersByTime(INSTALL_PAINT_MS);
		expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
	}
	expect(INSTALL_PAINT_MS).toBeLessThanOrEqual(200);
});

it("a quit that does not happen gives the page back", () => {
	const { updates, download, staged } = mac();
	download();
	staged();
	updates.install();
	vi.advanceTimersByTime(INSTALL_PAINT_MS + INSTALL_GIVE_UP_MS);
	expect(updates.view()).toMatchObject({ kind: "ready", version: "0.6.0" });
	// Something said no (unsaved edits, a chat that is still running): at once.
	updates.install();
	updates.installStopped();
	expect(updates.view()).toMatchObject({ kind: "ready" });
});

it("a chat that starts in the last moment is not cut off", () => {
	const { updates, download, staged, busy, updater } = mac();
	download();
	staged();
	updates.install();
	busy.value = true;
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	expect(updates.view()).toMatchObject({
		kind: "ready",
		installWhenIdle: true,
	});
	busy.value = false;
	updates.localChanged();
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
});

it("the menu waits for a running chat instead of closing the window on it", () => {
	const { updates, download, staged, busy, updater } = mac();
	download();
	staged();
	busy.value = true;
	updates.menuAction();
	vi.advanceTimersByTime(INSTALL_PAINT_MS);
	expect(updater.quitAndInstall).not.toHaveBeenCalled();
	expect(updates.view()).toMatchObject({ installWhenIdle: true });
});

it("a feed with no build for this Mac is not an update", () => {
	const { updater } = mac({ platform: "darwin", arch: "arm64" });
	const supported = (
		updater as unknown as {
			isUpdateSupported(info: object): boolean;
		}
	).isUpdateSupported;
	const info = (build: string) => ({
		version: "0.6.0",
		files: [{ url: `ytimesy-0.6.0-mac-${build}.zip` }],
	});
	expect(supported(info("x64"))).toBe(false);
	expect(supported(info("arm64"))).toBe(true);
	expect(supported(info("universal"))).toBe(true);
});
