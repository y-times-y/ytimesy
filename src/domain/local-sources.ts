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
		default:
			return `Your ${localProviderLabel(provider).replace(/\s*\(.*\)$/, "")} key`;
	}
}

/** CLI and plan logins first, then keys, in a steady order. */
const GROUP_ORDER: readonly LocalProvider[] = [
	"claude-code",
	"codex",
	"anthropic",
	"openai",
	"google",
	"xai",
	"openrouter",
];

export type LocalModelGroup<T> = {
	readonly provider: LocalProvider;
	readonly source: string;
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
			models: grouped,
		}));
}
