/**
 * Which Claude Code version each model needs, as the website lists it today
 * (`claudeCodeNeeds` of GET /api/version): a model listed after this app was
 * released can then ask for an update too. Data only: model ids and versions,
 * anything else is left out (parseClaudeCodeNeeds). It never says what to run
 * or where from, and it can only add to the built-in list. No account, no
 * cookie and nothing about this computer is sent. No answer: the last one, or
 * the built-in list alone.
 */
import {
	type ClaudeCodeNeeds,
	parseClaudeCodeNeeds,
} from "../../../../../src/domain/cli-model-requirements.ts";

export const NEEDS_TTL_MS = 4 * 60 * 60_000;
export const NEEDS_RETRY_MS = 15 * 60_000;
const TIMEOUT_MS = 8_000;
const MAX_CHARS = 64 * 1024;

export function createClaudeNeeds(input: {
	/** The app's own site. */
	readonly origin: string;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
}) {
	const now = input.now ?? Date.now;
	let needs: ClaudeCodeNeeds = {};
	let askAgainAt = 0;
	return {
		async read(): Promise<ClaudeCodeNeeds> {
			if (now() < askAgainAt) return needs;
			askAgainAt = now() + NEEDS_RETRY_MS;
			try {
				const response = await (input.fetch ?? fetch)(
					`${input.origin.replace(/\/+$/, "")}/api/version`,
					{
						headers: { accept: "application/json" },
						credentials: "omit",
						redirect: "error",
						signal: AbortSignal.timeout(TIMEOUT_MS),
					},
				);
				const text = response.ok ? await response.text() : "";
				if (!text || text.length > MAX_CHARS) return needs;
				const body = JSON.parse(text) as { claudeCodeNeeds?: unknown } | null;
				needs = parseClaudeCodeNeeds(body?.claudeCodeNeeds);
				askAgainAt = now() + NEEDS_TTL_MS;
			} catch {
				// The last list, or the built-in one alone.
			}
			return needs;
		},
	};
}
