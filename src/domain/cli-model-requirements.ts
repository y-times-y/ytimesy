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
