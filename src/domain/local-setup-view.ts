/**
 * Settings › This computer: one list row per way to run chats here, each with one state and one action.
 * Pure, so the card states and the footer are tested without a screen.
 */
import { ACP_AGENTS, type AcpProvider } from "./acp-agents";
import type { LocalChatsState, LocalLoginSource } from "./desktop-bridge";

export type LocalCardKey =
	| "claude-code"
	| "codex"
	| "grok"
	| "acp-antigravity"
	| "acp-grok"
	| "api-key";

export type LocalCardAction =
	| "install"
	| "check"
	| "sign-in"
	| "waiting"
	| "sign-out"
	| "use-codex-cli"
	| "use-env-key"
	| "use-grok-cli"
	| "install-agent"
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
	/** Where to get an agent CLI that was not found. */
	readonly installUrl?: string;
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
	const grokUse = !has("xai") && !grokEnv && logins?.grokCli.login === true;
	const grokCliUnusable =
		!has("xai") && !grokEnv && !grokUse && logins?.grokCli.unusable === true;

	return [
		{
			key: "claude-code",
			title: "Claude Code",
			line: "Runs here with your plan",
			done: claudeFound,
			action: claudeFound ? "check" : "install",
		},
		{
			key: "codex",
			title: "Codex",
			line: "Runs here with your plan",
			done: has("codex"),
			action: codexAction,
			use: codexUse ? "codex-cli" : undefined,
		},
		{
			key: "grok",
			title: "Grok",
			line: "Runs here with your Grok login or xAI key",
			done: has("xai"),
			action: grokUse ? "use-grok-cli" : grokEnv ? "use-env-key" : "add-key",
			use: grokUse ? "grok-cli" : grokEnv ? "xai-env" : undefined,
			note: grokCliUnusable
				? "The Grok CLI has no sign-in to reuse. Run grok login, or add an xAI key."
				: undefined,
		},
		...(Object.keys(ACP_AGENTS) as AcpProvider[]).map(
			(provider): LocalSetupCard => {
				const agent = ACP_AGENTS[provider];
				const found = state.acp?.[provider]?.found === true;
				return {
					key: provider,
					title: agent.name,
					line: "Runs here with its own login",
					done: found,
					action: found ? "check" : "install-agent",
					installUrl: agent.installUrl,
					...(found && state.acp?.[provider]?.signedIn === false
						? {
								note: `Not signed in. Run ${agent.signInCommand} in a terminal.`,
							}
						: {}),
				};
			},
		),
		{
			key: "api-key",
			title: "API keys",
			line: "OpenAI, Anthropic, Google, OpenRouter",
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
