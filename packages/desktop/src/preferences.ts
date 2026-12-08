/**
 * The app's own settings (not the account's): kept in preferences.json in the
 * app's data folder. No secrets here: keys and the device identity are in the
 * keychain store (local/store.ts).
 */
import fs from "node:fs";
import path from "node:path";

export type Preferences = {
	/** Start with the computer (hidden, in the tray or menu bar). */
	readonly launchAtLogin: boolean;
	/**
	 * Closing the window keeps the app in the tray while this computer runs
	 * local chats, so they keep working (Windows and Linux; a Mac app stays
	 * in the Dock and menu bar anyway).
	 */
	readonly keepRunningInTray: boolean;
	/** Told once that closing the window keeps it running in the tray. */
	readonly trayNoticeShown: boolean;
	/** The first signed-in start opened Settings › This computer once. */
	readonly firstRunDone: boolean;
	/** Opt-in computer use on a Mac (computer/service.ts): off until the person turns it on in Settings. */
	readonly computerUse: boolean;
	/** "stable" or "beta" updates (updates.ts). */
	readonly updateChannel: "stable" | "beta";
	/** "Remind me later" on an update: that version stays quiet until then (updates.ts). */
	readonly updateSnooze: {
		readonly version: string;
		readonly until: number;
	} | null;
};

export const DEFAULT_PREFERENCES: Preferences = {
	launchAtLogin: false,
	keepRunningInTray: true,
	trayNoticeShown: false,
	firstRunDone: false,
	computerUse: false,
	updateChannel: "stable",
	updateSnooze: null,
};

function snoozeOf(value: unknown): Preferences["updateSnooze"] {
	if (!value || typeof value !== "object") return null;
	const { version, until } = value as Record<string, unknown>;
	return typeof version === "string" && typeof until === "number"
		? { version, until }
		: null;
}

const FILE = "preferences.json";

/** The saved preferences, each unknown or missing one at its default. */
export function readPreferences(folder: string): Preferences {
	let saved: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(
			fs.readFileSync(path.join(folder, FILE), "utf8"),
		) as unknown;
		if (parsed && typeof parsed === "object")
			saved = parsed as Record<string, unknown>;
	} catch {
		// First start, or an unreadable file: the defaults.
	}
	const flag = (key: keyof Preferences) =>
		typeof saved[key] === "boolean"
			? (saved[key] as boolean)
			: (DEFAULT_PREFERENCES[key] as boolean);
	return {
		launchAtLogin: flag("launchAtLogin"),
		keepRunningInTray: flag("keepRunningInTray"),
		trayNoticeShown: flag("trayNoticeShown"),
		firstRunDone: flag("firstRunDone"),
		computerUse: flag("computerUse"),
		updateChannel: saved.updateChannel === "beta" ? "beta" : "stable",
		updateSnooze: snoozeOf(saved.updateSnooze),
	};
}

export function writePreferences(
	folder: string,
	change: Partial<Preferences>,
): Preferences {
	const next = { ...readPreferences(folder), ...change };
	try {
		fs.mkdirSync(folder, { recursive: true });
		const file = path.join(folder, FILE);
		// Written whole, then renamed: a crash never leaves half a file.
		fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, "\t"));
		fs.renameSync(`${file}.tmp`, file);
	} catch {
		// A read-only data folder: the choice lasts until the app quits.
	}
	return next;
}
