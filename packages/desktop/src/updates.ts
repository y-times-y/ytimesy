/**
 * Auto-update (electron-updater): installed builds look for a newer version
 * at the feed electron-builder.yml names (`publish`), shortly after launch
 * and every few hours, and download it in the background. It is installed
 * when the person quits, or at once from the menu's "Restart to Update";
 * never by itself, so a local chat running on this computer is not cut off.
 * Development runs and unpackaged builds never check.
 */
import type { AppUpdater } from "electron-updater";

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
	// The person's own choice to restart; never forced.
	updater.allowPrerelease = false;
	if (input.feedUrl)
		updater.setFeedURL({ provider: "generic", url: input.feedUrl });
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
	};
}
