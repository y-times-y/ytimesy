/**
 * The command line tool chats on this computer run (Claude Code), as Settings
 * and the model picker show it. Codex and Grok are not here: their chats call
 * ChatGPT and xAI with the sign-in, so the version of those CLIs changes
 * nothing (older apps still report them; the page ignores that). Pure: the
 * desktop app's main process detects and updates it
 * (packages/desktop/src/local/cli-tools); nothing here, and nothing about the
 * user's tools, goes to the ytimesy server.
 */

export const CLI_IDS = ["claude"] as const;
export type CliId = (typeof CLI_IDS)[number];

export function isCliId(value: unknown): value is CliId {
	return (
		typeof value === "string" && (CLI_IDS as readonly string[]).includes(value)
	);
}

/** The plain names, the public npm package that carries each tool's releases, and what ytimesy does with the tool. */
export const CLI_INFO: Record<
	CliId,
	{
		readonly name: string;
		readonly npmPackage: string;
		readonly bin: string;
		/** The manual command when ytimesy cannot or may not run the update. */
		readonly manualCommand: string;
	}
> = {
	claude: {
		name: "Claude Code",
		npmPackage: "@anthropic-ai/claude-code",
		bin: "claude",
		manualCommand: "claude update",
	},
};

/** How a copy was installed, read from where its real file lives. */
export type CliInstallMethod =
	| "native"
	| "npm"
	| "homebrew"
	| "bundled"
	| "unknown";

export type CliToolStatus =
	| "up-to-date"
	| "update-available"
	| "not-installed"
	/** Installed, but the newest version is not known (offline, or no source). */
	| "unknown";

export type CliToolState = {
	readonly id: CliId;
	readonly installed: boolean;
	readonly version: string | null;
	readonly method: CliInstallMethod | null;
	/** The newest public version, or null when it could not be read. */
	readonly latest: string | null;
	readonly status: CliToolStatus;
	/** Whether ytimesy can run the update itself, after the user agrees. */
	/** This copy is one the app may update by itself (never a Homebrew one). Absent in older apps. */
	readonly updatesItself?: boolean;
	readonly canUpdate: boolean;
	/** The command ytimesy would run (shown in the consent), when it can. */
	readonly command?: string;
	/** Why ytimesy cannot, and what to do instead (plain, short). */
	readonly manual?: string;
	/** What to run in a terminal instead, when there is one. */
	readonly manualCommand?: string;
};

/** Whether the app updates Claude Code by itself, and the version it last did that to. */
export type CliAutoUpdateView = {
	readonly on: boolean;
	readonly updatedTo?: string;
	/** An update began and no working copy was seen since: the command that repairs it. Only for when none is. */
	readonly repair?: string;
};

export type CliToolsState = {
	/** Absent in older apps, which never do. */
	readonly autoUpdate?: CliAutoUpdateView;
	readonly tools: readonly CliToolState[];
	/** Whether the newest versions could be read: "offline" keeps the last ones. */
	readonly registry: "ok" | "offline" | "pending";
	readonly checkedAt: number;
};

export type CliUpdateResult = {
	readonly id: CliId;
	readonly ok: boolean;
	/** The person declined the question: nothing ran. */
	readonly cancelled?: boolean;
	/** The version found after the update ran. */
	readonly version: string | null;
	/** What happened, in one plain line (the real reason on failure). */
	readonly message: string;
	/** On failure, the command to run in a terminal. */
	readonly manualCommand?: string;
};

export type CliUpdateProgress = {
	readonly id: CliId;
	/** One short line of the update's own output. */
	readonly line: string;
};

type Triple = readonly [number, number, number];

/** `2.1.337 (Claude Code)` or `codex-cli 0.174.0-beta.1` -> [2, 1, 337]; null when no version is in the text. */
export function parseVersion(text: string): Triple | null {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
	if (!match) return null;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** The version text itself (`2.1.337`, `0.174.0-beta.1`), or null. */
export function versionText(text: string): string | null {
	return /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(text)?.[0] ?? null;
}

/** Negative when a is older than b, 0 when equal, positive when newer; null when either has no version. */
export function compareVersions(a: string, b: string): number | null {
	const left = parseVersion(a);
	const right = parseVersion(b);
	if (!left || !right) return null;
	for (let index = 0; index < 3; index++) {
		const difference = (left[index] as number) - (right[index] as number);
		if (difference !== 0) return difference;
	}
	return 0;
}

/** The state of an installed tool against the newest public version. */
export function cliToolStatus(
	version: string | null,
	latest: string | null,
): CliToolStatus {
	if (!version) return "not-installed";
	if (!latest) return "unknown";
	const order = compareVersions(version, latest);
	if (order === null) return "unknown";
	return order < 0 ? "update-available" : "up-to-date";
}
