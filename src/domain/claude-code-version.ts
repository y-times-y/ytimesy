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
const TESTED_PATCH = Number(CLAUDE_CODE_PINNED_VERSION.split(".")[2]);

/** `2.1.321 (Claude Code)` or `claude 2.2.0` as [major, minor, patch]; null for anything else. */
export function parseClaudeCodeVersion(
	text: string | null | undefined,
): [number, number, number] | null {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? "");
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * One plain line when the installed CLI is older than the tested one or on a
 * later minor line; null when it is the tested line (newer patches included)
 * or when the version is not known. Never a reason to stop a turn.
 */
export function claudeCodeVersionNote(
	installed: string | null | undefined,
): string | null {
	const version = parseClaudeCodeVersion(installed);
	if (!version) return null;
	const [major, minor, patch] = version;
	const shown = `${major}.${minor}.${patch}`;
	if (
		major < TESTED_MAJOR ||
		(major === TESTED_MAJOR && minor < TESTED_MINOR) ||
		(major === TESTED_MAJOR && minor === TESTED_MINOR && patch < TESTED_PATCH)
	)
		return `Claude Code ${shown} is older than ${CLAUDE_CODE_PINNED_VERSION}, the version ytimesy is tested with. Update it for the best results.`;
	if (major > TESTED_MAJOR || minor > TESTED_MINOR)
		return `Claude Code ${shown} is newer than ytimesy has tested (${CLAUDE_CODE_PINNED_VERSION}). It should work; tell us if it does not.`;
	return null;
}
