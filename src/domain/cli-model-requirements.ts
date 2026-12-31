/**
 * The oldest installed CLI each model of a CLI-backed route needs. Only the
 * Claude Code route runs the user's CLI (the Codex route calls ChatGPT's
 * backend with the login and the Grok route calls xAI with the token, so
 * their CLI versions change no model: docs/local-execution.md, "Command line
 * tools").
 *
 * A minimum is written only where it is documented. Anything else is
 * "unknown" and is allowed: ytimesy never invents a number, and a model an
 * old CLI cannot start fails with the CLI's own message.
 */
import { compareVersions } from "./cli-tools";
import type { LocalProvider } from "./local-route";

export type CliMinimum = string | "unknown";

/**
 * Claude Code route models (directId in api-model-list.ts) and the Claude
 * Code build that first knows each one.
 *
 * Verified: Fable 5.2 and Mythos 5.2 first appear in Claude Code 2.1.321
 * (the build the Claude Agent SDK 0.3.321 bundles; guest-cli-pin.ts records
 * that 2.1.321 is "the first to know Fable 5.2 and Mythos 5.2"). The other
 * ids have no documented first version that was checked for this table, so
 * they stay "unknown" (allowed).
 */
export const CLAUDE_CODE_MODEL_MINIMUMS: Readonly<Record<string, CliMinimum>> =
	{
		"claude-opus-5-5": "unknown",
		"claude-sonnet-5-5": "unknown",
		"claude-opus-5-6": "unknown",
		"claude-sonnet-5-6": "unknown",
		"claude-haiku-5-5": "unknown",
		"claude-fable-5-1": "unknown",
		"claude-fable-5-2": "2.1.321",
		"claude-mythos-5-2": "2.1.321",
	};

/**
 * The first Claude Code build that knows each model the route lists. An older
 * one still runs a newer model, but takes its context window for 200K and
 * compacts there, so this locks nothing: the cloud's build must meet it
 * (client-version-minimums.test.ts), and a computer's is asked to update
 * (claude-code-version.ts).
 *
 * From "Version history" at code.claude.com/docs/en/model-config; the 5.6
 * models checked in the npm builds (none in 2.1.353, both in 2.1.354), and
 * their window measured (2.1.321: 200000, 2.1.358: 1000000).
 */
export const CLAUDE_CODE_MODEL_KNOWN_SINCE: Readonly<Record<string, string>> = {
	"claude-opus-5-6": "2.1.354",
	"claude-sonnet-5-6": "2.1.354",
	"claude-opus-5-5": "2.1.280",
	"claude-sonnet-5-5": "2.1.284",
	"claude-haiku-5-5": "2.1.293",
	"claude-fable-5-2": "2.1.321",
};

/** The oldest Claude Code that knows every model the route lists. */
export const CLAUDE_CODE_KNOWS_ALL_SINCE = Object.values(
	CLAUDE_CODE_MODEL_KNOWN_SINCE,
).reduce((newest, version) =>
	(compareVersions(version, newest) ?? 0) > 0 ? version : newest,
);

/** The Claude Code version each listed model needs: to start, and to get its own window. */
export type ClaudeCodeNeeds = Readonly<Record<string, string>>;

const MODEL_ID = /^claude-[a-z0-9-]{1,64}$/;
const RELEASE = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

/** What this build of ytimesy knows. The website serves it (/api/version), so an app older than a model learns of it. */
export const CLAUDE_CODE_NEEDS: ClaudeCodeNeeds = Object.fromEntries(
	[
		...new Set([
			...Object.keys(CLAUDE_CODE_MODEL_MINIMUMS),
			...Object.keys(CLAUDE_CODE_MODEL_KNOWN_SINCE),
		]),
	].flatMap((id) => {
		const known = CLAUDE_CODE_MODEL_KNOWN_SINCE[id];
		const starts = CLAUDE_CODE_MODEL_MINIMUMS[id];
		const versions = [known, starts].filter(
			(version): version is string => !!version && version !== "unknown",
		);
		return versions.length
			? [
					[
						id,
						versions.reduce((a, b) =>
							(compareVersions(a, b) ?? 0) < 0 ? b : a,
						),
					],
				]
			: [];
	}),
);

/** The served list as an app reads it: model ids and plain versions, anything else left out. */
export function parseClaudeCodeNeeds(value: unknown): ClaudeCodeNeeds {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value)
			.slice(0, 200)
			.filter(
				(entry): entry is [string, string] =>
					MODEL_ID.test(entry[0]) &&
					typeof entry[1] === "string" &&
					RELEASE.test(entry[1]),
			),
	);
}

/**
 * Whether an installed Claude Code is too old for a model the route lists: it
 * cannot start one, or gives one the wrong window. The app then updates it by
 * itself (cli-tools/auto-update.ts). An unreadable version is not too old.
 *
 * `served` is the website's list. It only adds to the built-in one, never
 * lowers it, and a version npm does not have yet asks for nothing.
 */
export function claudeCodeTooOld(
	installed: string,
	served: { readonly needs: ClaudeCodeNeeds; readonly newest: string } = {
		needs: {},
		newest: "0.0.0",
	},
): boolean {
	const older = (than: string) => (compareVersions(installed, than) ?? 0) < 0;
	return (
		Object.values(CLAUDE_CODE_NEEDS).some(older) ||
		Object.values(served.needs).some(
			(version) =>
				older(version) && (compareVersions(version, served.newest) ?? 1) <= 0,
		)
	);
}

/** The minimum CLI version for a model of a CLI-backed route, or "unknown". */
export function modelCliMinimum(
	provider: LocalProvider,
	modelId: string,
): CliMinimum {
	if (provider !== "claude-code") return "unknown";
	return CLAUDE_CODE_MODEL_MINIMUMS[modelId] ?? "unknown";
}

/**
 * The minimum version when the installed CLI is too old for the model; null
 * when the model is usable (known to be new enough, an unknown minimum, or an
 * installed version that could not be read).
 */
export function modelNeedsCliUpdate(
	provider: LocalProvider,
	modelId: string,
	installed: string | null | undefined,
): string | null {
	const minimum = modelCliMinimum(provider, modelId);
	if (minimum === "unknown" || !installed) return null;
	const order = compareVersions(installed, minimum);
	return order !== null && order < 0 ? minimum : null;
}
