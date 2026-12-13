/**
 * The desktop app's customizations as its page sees them
 * (`window.ytimesyDesktop.mods`): the files of the mods folder on this
 * computer (`<userData>/mods`, a git repo the app owns), its history, and
 * safe mode. The page applies them; the app only reads and writes the folder.
 */

/** Why customizations are off right now; null when they are on. */
export type SafeModeReason = "menu" | "flag" | "crashes" | "settings";

export type SafeModeState = {
	readonly on: boolean;
	readonly reason: SafeModeReason | null;
};

export type UserStyleFile = {
	/** `styles/<name>.css` in the mods folder. */
	readonly path: string;
	readonly css: string;
};

export type ModsSnapshot = {
	/** Where the files live on this computer (the Customize chat's folder). */
	readonly folder: string;
	readonly safeMode: SafeModeState;
	readonly styles: readonly UserStyleFile[];
};

export type ModsHistoryEntry = {
	readonly hash: string;
	readonly label: string;
	/** Epoch ms. */
	readonly at: number;
};

export interface ModsBridge {
	read(): Promise<ModsSnapshot>;
	/** Pushed when a file of the folder changes (hot reload) or safe mode turns on or off. */
	onChanged(listener: (snapshot: ModsSnapshot) => void): () => void;
	/** Makes the mods folder a project folder for local chats; returns it. */
	prepareCustomize(): Promise<{ readonly folder: string }>;
	/** Undoes the last change (unsaved edits first, then the last checkpoint). */
	undo(): Promise<{ readonly undone: string | null }>;
	/** Newest first; with a path (a style file or a mod's folder), its versions only. */
	history(path?: string): Promise<readonly ModsHistoryEntry[]>;
	/** Puts a path back as it was in a version (as a new version). */
	restore(path: string, hash: string): Promise<void>;
	/** Turns every customization off (or back on) in one step. */
	setSafeMode(on: boolean): Promise<SafeModeState>;
}
