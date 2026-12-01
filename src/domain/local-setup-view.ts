/**
 * Settings › This computer as the same cards the cloud's model step shows:
 * one card per way to run chats here, each with one state and one action.
 * Pure, so the card states and the footer are tested without a screen.
 */
import type { LocalChatsState, LocalLoginSource } from "./desktop-bridge";

export type LocalCardKey = "claude-code" | "codex" | "grok" | "api-key";

export type LocalCardAction =
	| "install"
	| "check"
	| "sign-in"
	| "waiting"
	| "sign-out"
	| "use-codex-cli"
	| "use-env-key"
	| "add-key";

export type LocalSetupCard = {
	readonly key: LocalCardKey;
	readonly title: string;
	readonly line: string;
	/** Connected: the card shows a check. */
	readonly done: boolean;
	readonly action: LocalCardAction;
	/** The login this card's "Use it" takes. */
	readonly use?: LocalLoginSource;
	/** One plain extra line (a login that was found but cannot be used). */
	readonly note?: string;
};

const API_KEY_PROVIDERS = ["openai", "anthropic", "google", "openrouter"];

export function localSetupCards(state: LocalChatsState): LocalSetupCard[] {
	const has = (provider: string) =>
		(state.providers as readonly string[]).includes(provider);
	const logins = state.logins;
	const claudeFound = Boolean(state.claudeCode) || has("claude-code");

	const codexUse = !has("codex") && logins?.codexCli.login === true;
	const codexAction: LocalCardAction = has("codex")
		? "sign-out"
		: state.codexSignIn?.status === "pending"
			? "waiting"
			: codexUse
				? "use-codex-cli"
				: "sign-in";

	const grokEnv = !has("xai") && logins?.xaiEnvKey === true;
	const grokCliFound = Boolean(
		logins?.grokCli.version || logins?.grokCli.login,
	);

	return [
		{
			key: "claude-code",
			title: "Claude Code",
			line: "Your Claude plan, running here.",
			done: claudeFound,
			action: claudeFound ? "check" : "install",
		},
		{
			key: "codex",
			title: "ChatGPT subscription",
			line: "Your Codex plan, running here.",
			done: has("codex"),
			action: codexAction,
			use: codexUse ? "codex-cli" : undefined,
		},
		{
			key: "grok",
			title: "Grok",
			line: "Your xAI key.",
			done: has("xai"),
			action: grokEnv ? "use-env-key" : "add-key",
			use: grokEnv ? "xai-env" : undefined,
			note:
				!has("xai") && !grokEnv && grokCliFound
					? "A Grok login was found but cannot be reused. Add an xAI key."
					: undefined,
		},
		{
			key: "api-key",
			title: "API key",
			line: "Your OpenAI, Anthropic, Google or OpenRouter key.",
			done: API_KEY_PROVIDERS.some(has),
			action: "add-key",
		},
	];
}

/** The one thing still missing before a local chat can start, or null. */
export function localStartBlocker(state: LocalChatsState): string | null {
	if (!state.paired) return "Turn on this computer first.";
	const model = state.providers.length > 0 || Boolean(state.claudeCode);
	if (!model) return "Connect a model first.";
	if (state.folders.length === 0) return "Add a project folder first.";
	return null;
}

export function computerStatusLine(
	state: Pick<LocalChatsState, "runner" | "running">,
): string {
	if (state.runner === "running") {
		if (state.running > 0)
			return `Running ${state.running} chat${state.running === 1 ? "" : "s"}`;
		return "Ready";
	}
	return "Paused";
}

/** A folder's name: the last part of its path. */
export function folderLabel(path: string): string {
	const parts = path.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? path;
}

/** Shortens in the middle, keeping the start and the end of a long path. */
export function middleTruncate(text: string, max: number): string {
	if (text.length <= max) return text;
	const keep = max - 1;
	const head = Math.ceil(keep / 2);
	const tail = keep - head;
	return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}
