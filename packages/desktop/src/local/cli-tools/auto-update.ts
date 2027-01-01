/**
 * Claude Code updates itself here when it is too old for a model ytimesy
 * lists: an old one gives a new model the wrong context window, or cannot run
 * it. Only then, never for being a few releases behind. The commands are the
 * same allow-list as the Update button's (update.ts); a copy ytimesy may not
 * update stays the person's.
 *
 * When it is safe (measured 2026-12-31 with real builds, a session open
 * during the update; docs/local-execution.md): Claude Code's own installer
 * adds the new version beside the running one, so an open terminal does not
 * matter. npm replaces the file, so that waits until no `claude` is open
 * anywhere on the computer. ytimesy's own turns are waited for always.
 * Homebrew copies are left to the person (planAutoUpdate).
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	type ClaudeCodeNeeds,
	claudeCodeTooOld,
} from "../../../../../src/domain/cli-model-requirements.ts";
import {
	type CliAutoUpdateView,
	type CliToolState,
	compareVersions,
} from "../../../../../src/domain/cli-tools.ts";

/** One try a day for a version that did not move (offline, no permission, a slow channel). */
export const TRY_AGAIN_AFTER_MS = 24 * 60 * 60_000;
export const FIRST_CHECK_MS = 60_000;
export const CHECK_EVERY_MS = 60 * 60_000;
/** Something was open: look again soon. */
export const WAITING_CHECK_MS = 2 * 60_000;

export type AutoUpdateOutcome = {
	readonly ok: boolean;
	readonly version?: string;
	/** It stopped before touching the file, because something was open. */
	readonly waited?: boolean;
	/** No working copy is left, and the old one could not be put back. */
	readonly broken?: boolean;
};

export type AutoUpdateCheck =
	| "off"
	| "current"
	| "manual"
	| "tried"
	| "waiting"
	| "updated"
	| "failed";

type Saved = {
	readonly off?: boolean;
	readonly tried?: { readonly version: string; readonly at: number };
	readonly updatedTo?: string;
	/**
	 * How to repair it, kept from just before the file is replaced until a
	 * working copy was seen: a crash in between is then said too.
	 */
	readonly repair?: string;
};

export function createAutoUpdate(input: {
	/** Where the choice and the last try are kept. */
	readonly file: string;
	readonly claude: () => Promise<CliToolState | undefined>;
	/** The website's list of what each model needs (claude-needs.ts); none when it did not answer. */
	readonly needs?: () => Promise<ClaudeCodeNeeds>;
	/** A turn or a helper of ytimesy runs now. */
	readonly busy: () => boolean;
	/** A `claude` runs anywhere on this computer. */
	readonly openElsewhere: () => Promise<boolean>;
	/** The person turned updates off in Claude Code itself. */
	readonly turnedOff: () => boolean;
	/** Runs it; `guard` is asked right before the file is replaced. */
	readonly update: (
		guard: (repair: string) => Promise<boolean>,
	) => Promise<AutoUpdateOutcome>;
	readonly updated: (version: string) => void;
	readonly now?: () => number;
}) {
	const now = input.now ?? Date.now;
	let saved: Saved = {};
	try {
		const read = JSON.parse(fs.readFileSync(input.file, "utf8")) as Saved;
		if (read && typeof read === "object") saved = read;
	} catch {
		// Never saved: on, and nothing tried.
	}
	const save = (next: Saved) => {
		saved = next;
		try {
			fs.mkdirSync(path.dirname(input.file), { recursive: true });
			fs.writeFileSync(input.file, JSON.stringify(saved), { mode: 0o600 });
		} catch {
			// Kept in memory for this launch.
		}
	};
	let checking: Promise<AutoUpdateCheck> | undefined;

	const look = async (): Promise<AutoUpdateCheck> => {
		if (saved.off || input.turnedOff()) return "off";
		const tool = await input.claude();
		if (!tool?.version || !tool.latest) return "current";
		const needs = (await input.needs?.()) ?? {};
		if (!claudeCodeTooOld(tool.version, { needs, newest: tool.latest }))
			return "current";
		if ((compareVersions(tool.version, tool.latest) ?? 0) >= 0)
			return "current";
		if (!tool.updatesItself) return "manual";
		const { tried } = saved;
		if (
			tried?.version === tool.version &&
			now() - tried.at < TRY_AGAIN_AFTER_MS
		)
			return "tried";
		const clear = async () =>
			!saved.off &&
			!input.busy() &&
			(tool.method === "native" || !(await input.openElsewhere())) &&
			!input.busy();
		if (!(await clear())) return "waiting";
		const outcome = await input.update(async (repair) => {
			if (!(await clear())) return false;
			save({ ...saved, repair });
			return true;
		});
		if (outcome.waited) return "waiting";
		if (!outcome.broken) {
			const { repair: _repair, ...works } = saved;
			save(works);
		}
		if (!outcome.ok || !outcome.version) {
			save({ ...saved, tried: { version: tool.version, at: now() } });
			return "failed";
		}
		save({ updatedTo: outcome.version, ...(saved.off ? { off: true } : {}) });
		input.updated(outcome.version);
		return "updated";
	};

	return {
		view: (): CliAutoUpdateView => ({
			on: !saved.off,
			...(saved.updatedTo ? { updatedTo: saved.updatedTo } : {}),
			...(saved.repair ? { repair: saved.repair } : {}),
		}),
		set(on: boolean) {
			const { off: _off, ...rest } = saved;
			save(on ? rest : { ...rest, off: true });
		},
		check(): Promise<AutoUpdateCheck> {
			checking ??= look().finally(() => {
				checking = undefined;
			});
			return checking;
		},
	};
}

export type AutoUpdate = ReturnType<typeof createAutoUpdate>;

/** Claude Code's own switches for "do not update", in the environment or the person's settings. */
export function updatesTurnedOff(env: NodeJS.ProcessEnv, home: string) {
	const on = (value: unknown) =>
		value === true ||
		(typeof value === "string" && /^(1|true|yes|on)$/i.test(value.trim()));
	const either = (values: Readonly<Record<string, unknown>> | undefined) =>
		on(values?.DISABLE_AUTOUPDATER) || on(values?.DISABLE_UPDATES);
	if (either(env)) return true;
	try {
		const settings = JSON.parse(
			fs.readFileSync(
				path.join(
					env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude"),
					"settings.json",
				),
				"utf8",
			),
		) as { env?: Record<string, unknown> };
		return either(settings.env);
	} catch {
		return false;
	}
}

/**
 * Whether a `claude` runs on this computer, from the programs' names only
 * (never their arguments, which can hold what the person typed). A list that
 * cannot be read counts as one that is open.
 */
export async function claudeOpenHere(
	input: {
		readonly list?: () => Promise<{ code: number | null; stdout: string }>;
	} = {},
): Promise<boolean> {
	const list =
		input.list ??
		(() =>
			new Promise<{ code: number | null; stdout: string }>((resolve) => {
				execFile(
					"/bin/ps",
					["-axo", "comm="],
					{ timeout: 5_000, maxBuffer: 4 * 1024 * 1024, env: {} },
					(error, stdout) =>
						resolve({ code: error ? 1 : 0, stdout: String(stdout) }),
				);
			}));
	const { code, stdout } = await list();
	if (code !== 0 || !stdout.trim()) return true;
	return stdout
		.split("\n")
		.some((line) => /(^|\/)claude(\.exe)?$/.test(line.trim()));
}
