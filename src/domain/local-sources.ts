/**
 * Where a computer's models come from (docs/local-execution.md, "Logins"):
 * a CLI or plan signed in on the computer, or a key the person saved there.
 * The picker groups a computer's models by that login and says so in one
 * short line.
 */
import { type LocalProvider, localProviderLabel } from "./local-route";

/** The one line under a group: the login that provides its models. */
export function localSourceLine(provider: LocalProvider): string {
	switch (provider) {
		case "claude-code":
			return "Claude Code on this computer";
		case "codex":
			return "ChatGPT plan on this computer";
		case "acp-antigravity":
			return "Antigravity on this computer";
		case "acp-grok":
			return "Grok Build on this computer";
		default:
			return `Your ${localProviderLabel(provider).replace(/\s*\(.*\)$/, "")} key`;
	}
}

/** The plain name of a source, as a section head and a rail tooltip. */
export function localSourceName(provider: LocalProvider): string {
	switch (provider) {
		case "claude-code":
			return "Claude Code";
		case "codex":
			return "Codex";
		case "acp-antigravity":
			return "Antigravity";
		case "acp-grok":
			return "Grok Build";
		case "xai":
			return "Grok";
		case "anthropic":
			return "Anthropic";
		case "openai":
			return "OpenAI";
		case "google":
			return "Google";
		case "openrouter":
			return "OpenRouter";
	}
}

/** Plan-backed logins (no price, included in the plan) against pasted keys. */
export function localSourceIsPlan(provider: LocalProvider): boolean {
	return (
		provider === "claude-code" ||
		provider === "codex" ||
		provider === "acp-antigravity" ||
		provider === "acp-grok"
	);
}

/** The key ModelProviderLogo knows this source by. */
export function localSourceLogo(provider: LocalProvider): string {
	return provider === "xai" ? "x-ai" : provider;
}

/** CLI and plan logins first, then keys, in a steady order. */
const GROUP_ORDER: readonly LocalProvider[] = [
	"claude-code",
	"codex",
	"acp-antigravity",
	"acp-grok",
	"anthropic",
	"openai",
	"google",
	"xai",
	"openrouter",
];

export type LocalModelGroup<T> = {
	readonly provider: LocalProvider;
	readonly source: string;
	readonly name: string;
	readonly plan: boolean;
	readonly models: T[];
};

export function groupLocalModels<
	T extends { readonly provider: LocalProvider },
>(models: readonly T[]): LocalModelGroup<T>[] {
	const byProvider = new Map<LocalProvider, T[]>();
	for (const model of models)
		byProvider.set(model.provider, [
			...(byProvider.get(model.provider) ?? []),
			model,
		]);
	const rank = (provider: LocalProvider) =>
		GROUP_ORDER.indexOf(provider) + 1 || 99;
	return [...byProvider.entries()]
		.sort(([a], [b]) => rank(a) - rank(b))
		.map(([provider, grouped]) => ({
			provider,
			source: localSourceLine(provider),
			name: localSourceName(provider),
			plan: localSourceIsPlan(provider),
			models: grouped,
		}));
}
