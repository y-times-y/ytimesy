import { CLAUDE_CODE_KNOWS_ALL_SINCE } from "./cli-model-requirements";
import { compareVersions } from "./cli-tools";
import { PINNED_CLAUDE_AGENT_SDK_VERSION } from "./guest-cli-pin";

/**
 * The Claude Code CLI version ytimesy has tested. The cloud pins the Agent SDK
 * (0.3.N bundles Claude Code 2.1.N), so the pinned CLI is 2.1.<SDK patch>.
 * A computer runs whatever `claude` the person installed: outside this line
 * ytimesy says so once, and never blocks a turn for it.
 *
 * Verified on a computer: 2.1.321 (docs/local-claude-parity.md). Raise the
 * line when a newer one has been run through the real-login proof.
 */
export const CLAUDE_CODE_PINNED_VERSION = `2.1.${PINNED_CLAUDE_AGENT_SDK_VERSION.split(".")[2]}`;

const TESTED_MAJOR = 2;
const TESTED_MINOR = 1;

/** `2.1.321 (Claude Code)` or `claude 2.2.0` as [major, minor, patch]; null for anything else. */
export function parseClaudeCodeVersion(
	text: string | null | undefined,
): [number, number, number] | null {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? "");
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * One plain line when the installed CLI does not know every Claude model here
 * (it gives the newest ones a 200K window) or is on a later minor line than
 * tested; null otherwise, or when the version is not known. Not said for being
 * a few patches behind the cloud's. Never a reason to stop a turn.
 */
export function claudeCodeVersionNote(
	installed: string | null | undefined,
): string | null {
	const version = parseClaudeCodeVersion(installed);
	if (!version) return null;
	const [major, minor, patch] = version;
	const shown = `${major}.${minor}.${patch}`;
	if ((compareVersions(shown, CLAUDE_CODE_KNOWS_ALL_SINCE) ?? 0) < 0)
		return `Claude Code ${shown} is older than ${CLAUDE_CODE_KNOWS_ALL_SINCE}, the first that knows the newest Claude models. Update it to use their full context.`;
	if (major > TESTED_MAJOR || minor > TESTED_MINOR)
		return `Claude Code ${shown} is newer than ytimesy has tested (${CLAUDE_CODE_PINNED_VERSION}). It should work; tell us if it does not.`;
	return null;
}
