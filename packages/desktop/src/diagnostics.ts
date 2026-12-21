/**
 * Diagnostics the person can copy or save and send us when something goes
 * wrong (Help › Copy Diagnostics, and the crash dialog). Only facts about the
 * app and the computer's setup: versions, states and counts. Never a path, a
 * folder or file name, a URL, a key, an account or any chat content.
 */
import type { LocalChatsState } from "../../../src/domain/desktop-bridge.ts";

export type DiagnosticsInput = {
	readonly appVersion: string;
	readonly versions: {
		readonly electron?: string;
		readonly chrome?: string;
		readonly node?: string;
	};
	readonly platform: string;
	readonly osRelease: string;
	readonly arch: string;
	readonly locale: string;
	readonly packaged: boolean;
	readonly uptimeSeconds: number;
	readonly updateChannel: string;
	readonly updateState: string;
	readonly local: LocalChatsState | null;
	/** Recent app events by name (offline_shown, page_crashed…), oldest first. */
	readonly events: readonly string[];
	/** Recent renderer exits: reason and exit code only. */
	readonly crashes: readonly { reason: string; exitCode: number }[];
	readonly keychain: boolean;
	/** Customizations: how many apply now, and whether safe mode turned them off. */
	readonly mods?: {
		readonly on: number;
		readonly safeMode: boolean;
		/** Customize turns that changed something: how often `look` ran (counts only). */
		readonly customize?: {
			readonly changedTurns: number;
			readonly turnsWithLook: number;
			readonly looks: number;
			readonly refusals: number;
			readonly critiqueRounds: number;
		};
	};
};

export function diagnosticsReport(input: DiagnosticsInput) {
	const local = input.local;
	return {
		app: {
			version: input.appVersion,
			packaged: input.packaged,
			electron: input.versions.electron ?? null,
			chrome: input.versions.chrome ?? null,
			node: input.versions.node ?? null,
			uptimeMinutes: Math.round(input.uptimeSeconds / 60),
			updates: { channel: input.updateChannel, state: input.updateState },
		},
		system: {
			platform: input.platform,
			release: input.osRelease,
			arch: input.arch,
			locale: input.locale,
			keychain: input.keychain,
		},
		mods: input.mods
			? {
					on: input.mods.on,
					safeMode: input.mods.safeMode,
					...(input.mods.customize ? { customize: input.mods.customize } : {}),
				}
			: null,
		localChats: local
			? {
					paired: local.paired,
					runner: local.runner,
					running: local.running,
					folders: local.folders.length,
					providers: [...local.providers].sort(),
					git: local.git === undefined ? "not checked" : Boolean(local.git),
					gitBash: local.gitBash ?? null,
					claudeCode: Boolean(local.claudeCode),
				}
			: null,
		recent: {
			events: input.events.slice(-20),
			crashes: input.crashes.slice(-5).map((crash) => ({
				reason: crash.reason,
				exitCode: crash.exitCode,
			})),
		},
	};
}

export function diagnosticsText(input: DiagnosticsInput) {
	return `ytimesy desktop diagnostics (no chat content, paths or keys)\n${JSON.stringify(
		diagnosticsReport(input),
		null,
		2,
	)}\n`;
}
