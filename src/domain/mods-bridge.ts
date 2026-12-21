/**
 * The desktop app's customizations as its page sees them
 * (`window.ytimesyDesktop.mods`): the files of the mods folder on this
 * computer (`<userData>/mods`, a git repo the app owns), its history, and
 * safe mode. The page applies them; the app only reads and writes the folder.
 */
import type { ModDataAnswer, ModDataEvent } from "./mod-data";
import type { ModSource } from "./mod-registry";
import type { CustomizeReview } from "./mods-self-check";
import type {
	PluginApprovalAnswer,
	PluginApprovalRequest,
} from "./plugin-approval";

/** Why customizations are off right now; null when they are on. */
export type SafeModeReason =
	| "menu"
	| "flag"
	| "crashes"
	| "settings"
	| "shortcut";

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
	/** Which push this is (each is numbered); the page reports the one it shows. */
	readonly stamp?: number;
	/** Where the files live on this computer (the Customize chat's folder). */
	readonly folder: string;
	readonly safeMode: SafeModeState;
	readonly styles: readonly UserStyleFile[];
	/** Every mod and plugin folder with its text files (mod-registry.ts loads them); absent in older apps. */
	readonly mods?: readonly ModSource[];
	/** Mods the person turned off (folder names). */
	readonly off?: readonly string[];
	/** "Allow full-access plugins" (Settings); off by default. */
	readonly allowPlugins?: boolean;
	/** "Always approve plugins": an agent's plugin runs without a card; off by default. */
	readonly autoApprovePlugins?: boolean;
	/** Cards waiting for the person: agent-written plugins that ask to run. */
	readonly pluginApprovals?: readonly PluginApprovalRequest[];
	/** "Review big visual changes twice" (Settings): the Customize chat critiques a theme or new panel before finishing. On unless turned off. */
	readonly reviewBigChanges?: boolean;
	/** Full-access plugins in the folder (desktop only). */
	readonly plugins?: readonly PluginView[];
};

/** A full-access plugin as Settings shows it. */
export type PluginView = {
	readonly folder: string;
	readonly name: string;
	readonly version: string;
	readonly description: string;
	/** The person allowed it after the full-access prompt. */
	readonly trusted: boolean;
	/**
	 * blocked: not allowed (the switch is off, or this plugin is not allowed);
	 * off: safe mode or turned off; failed: did not start, crashed or hung.
	 */
	readonly state:
		| "blocked"
		| "off"
		| "starting"
		| "running"
		| "stopped"
		| "failed";
	readonly message: string | null;
	/** Its tools' names while it runs. */
	readonly tools: readonly string[];
};

/** A mod's request through the app (checked against its manifest again by the app). */
export type ModFetchRequest = {
	readonly url: string;
	readonly method?: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly body?: string;
};
export type ModFetchResponse = {
	readonly status: number;
	readonly text: string;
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
	/** The end of a Customize turn that changed something: before/after, kept or gone back (absent in older apps). */
	onReview?(listener: (review: CustomizeReview) => void): () => void;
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
	/** The mod loaded cleanly: a later crash goes back to this version. */
	markGood?(folder: string): Promise<void>;
	/**
	 * The page decided a mod crashed for good (mod-bridge-protocol.ts): back to
	 * its last working version, or off when it never worked.
	 */
	crashed?(
		folder: string,
	): Promise<{ readonly action: "reverted" | "turned-off" }>;
	setModOn?(folder: string, on: boolean): Promise<void>;
	/** Back to the mod's first version. */
	reset?(folder: string): Promise<void>;
	remove?(folder: string): Promise<void>;
	/** Adds a mod from its files (an example), as one version. */
	add?(folder: string, files: Readonly<Record<string, string>>): Promise<void>;
	/** Fetches a mod from a git address and says what it can do; installs nothing. */
	previewInstall?(address: string): Promise<ModInstallPreview>;
	confirmInstall?(token: string): Promise<{ readonly folder: string }>;
	cancelInstall?(token: string): Promise<void>;
	/** A mod's `net.fetch`, made by the app (no cookies, listed hosts only). */
	fetch?(folder: string, request: ModFetchRequest): Promise<ModFetchResponse>;
	/** The last value an allowed, running plugin published under a key (mod-data.ts). */
	dataGet?(plugin: string, key: string): Promise<ModDataAnswer>;
	/** A mod's call of a plugin's data handler; the plugin answers JSON or a typed refusal. */
	dataCall?(
		plugin: string,
		name: string,
		args: unknown,
	): Promise<ModDataAnswer>;
	/** A plugin published, or its data went away (it stopped, was switched off, safe mode). */
	onData?(listener: (event: ModDataEvent) => void): () => void;
	/** "Review big visual changes twice". */
	setReviewBigChanges?(on: boolean): Promise<void>;
	/** The person's click on that card; ignored unless the card is still waiting. */
	answerPluginApproval?(
		id: string,
		answer: PluginApprovalAnswer,
	): Promise<void>;
	/** "Always approve plugins" (Settings, Mods): agent-written plugins run without a card. */
	setAutoApprovePlugins?(on: boolean): Promise<void>;
	/** "Allow full-access plugins". */
	setAllowPlugins?(on: boolean): Promise<void>;
	/** The person's answer to one plugin's full-access prompt. */
	trustPlugin?(folder: string, on: boolean): Promise<void>;
}

export type ModInstallPreview = {
	readonly token: string;
	readonly folder: string;
	readonly name: string;
	readonly version: string;
	readonly description: string;
	readonly kind: "mod" | "plugin";
	readonly capabilities: readonly string[];
	readonly net: readonly string[];
	readonly slots: readonly string[];
	readonly replaces: boolean;
};
