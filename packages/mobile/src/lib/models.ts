import type { ListedModel } from "#/domain/listed-model";
import type { SendBlocker } from "#/domain/send-blocked";

/** Models of one source in the picker: a plan, or a maker on the person's key. */
export type ModelSection = {
	readonly id: string;
	readonly title: string;
	readonly caption: string;
	readonly models: readonly ListedModel[];
};

const MAKERS: Readonly<Record<string, string>> = {
	anthropic: "Anthropic",
	openai: "OpenAI",
	"x-ai": "xAI",
	google: "Google",
	meta: "Meta",
	moonshotai: "Moonshot AI",
	deepseek: "DeepSeek",
	qwen: "Qwen",
	mistralai: "Mistral",
	"z-ai": "Z.ai",
	openrouter: "OpenRouter",
};

const MAKER_BY_NAME: readonly (readonly [RegExp, string])[] = [
	[/^(gpt|codex|chatgpt|o\d)/i, "openai"],
	[/^claude/i, "anthropic"],
	[/^gemini/i, "google"],
	[/^grok/i, "x-ai"],
	[/^deepseek/i, "deepseek"],
	[/^qwen/i, "qwen"],
	[/^kimi/i, "moonshotai"],
	[/^(llama|muse)/i, "meta"],
	[/^glm/i, "z-ai"],
];

/** The maker of a model on a key ("api/<connection>/<model>"); null for a plan's. */
function keyMaker(id: string): string | null {
	const model = /^api\/[^/]+\/(.+)$/.exec(id)?.[1];
	if (!model) return null;
	const name = decodeURIComponent(model);
	if (name.includes("/")) return name.split("/")[0] ?? null;
	return (
		MAKER_BY_NAME.find(([pattern]) => pattern.test(name))?.[1] ?? "openrouter"
	);
}

/** The runtime a model runs on: only the ChatGPT plan's ids are bare. */
export const harnessOf = (modelId: string) =>
	modelId.includes("/") ? "api" : "codex";

/** The plans first (ChatGPT, Claude), then each maker's models on a key. */
export function modelSections(
	chatgpt: readonly ListedModel[],
	api: readonly ListedModel[],
): ModelSection[] {
	const makers = new Map<string, ListedModel[]>();
	for (const model of api) {
		const maker = keyMaker(model.id);
		if (maker) makers.set(maker, [...(makers.get(maker) ?? []), model]);
	}
	return [
		{
			id: "chatgpt",
			title: "OpenAI",
			caption: "ChatGPT plan",
			models: chatgpt,
		},
		{
			id: "claude",
			title: "Anthropic",
			caption: "Claude plan",
			models: api.filter(({ id }) => id.startsWith("claude-code/")),
		},
		...[...makers].map(([maker, models]) => ({
			id: `key-${maker}`,
			title: MAKERS[maker] ?? maker,
			caption: "Your API key",
			models,
		})),
	].filter(({ models }) => models.length > 0);
}

export const offersFast = (model: ListedModel) =>
	model.supportsFastMode === true ||
	(model.speeds ?? []).some(({ id }) => id === "fast");

/**
 * What keeps a message from being sent, if anything. The server answers for
 * the runtime it was asked about; a model the person has from any other
 * source can send all the same. Nothing works without GitHub.
 */
export function sendBlocker(input: {
	readonly canSend: boolean;
	readonly blockers: readonly SendBlocker[];
	readonly model: ListedModel | undefined;
	readonly sections: readonly ModelSection[];
}): SendBlocker | null {
	if (input.canSend) return null;
	if (input.blockers.includes("github")) return "github";
	const usable = input.sections.some(({ models }) =>
		models.some(({ id }) => id === input.model?.id),
	);
	return usable ? null : (input.blockers[0] ?? null);
}
