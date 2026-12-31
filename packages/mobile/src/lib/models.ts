import { AUTHOR_LABELS } from "#/domain/browse-models";
import { reasoningLevelLabel } from "#/domain/helper-runs-on";
import type { ListedModel } from "#/domain/listed-model";
import {
	type LocalProvider,
	localProviderLabel,
	parseLocalRouteId,
} from "#/domain/local-route";
import type { SendBlocker } from "#/domain/send-blocked";
import { XAI_SUBSCRIPTION_LABEL } from "#/domain/xai-subscription";

/** Models of one source in the picker: a plan, a key's maker, or an endpoint. */
export type ModelSection = {
	readonly id: string;
	readonly title: string;
	readonly caption: string;
	/** Whose logo stands for it (components/marks.tsx). */
	readonly mark: string;
	readonly models: readonly ListedModel[];
};

const MAKERS: Readonly<Record<string, string>> = {
	...AUTHOR_LABELS,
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

/** Who makes a model on a connection ("api/<connection>/<model>"); null when not known. */
function makerOf(id: string): string | null {
	const model = /^api\/[^/]+\/(.+)$/.exec(id)?.[1];
	if (!model) return null;
	const name = decodeURIComponent(model);
	const maker = name.includes("/")
		? name.split("/")[0]
		: MAKER_BY_NAME.find(([pattern]) => pattern.test(name))?.[1];
	return maker && maker in MAKERS ? maker : null;
}

const markFor = (maker: string | null) =>
	maker === "google" ? "gemini" : (maker ?? "custom");

const LOCAL_MARKS: Readonly<Record<LocalProvider, string>> = {
	anthropic: "anthropic",
	"claude-code": "anthropic",
	openai: "openai",
	codex: "openai",
	google: "gemini",
	openrouter: "openrouter",
	xai: "grok",
	ollama: "custom",
	"lm-studio": "custom",
	"local-server": "custom",
};

/** The logo for a model, from its id alone. */
export function markOf(model: ListedModel): string {
	if (model.id.startsWith("claude-code/")) return "anthropic";
	const local = parseLocalRouteId(model.id);
	if (local) return LOCAL_MARKS[local.provider];
	if (!model.id.startsWith("api/")) return "openai";
	return markFor(makerOf(model.id));
}

const BETWEEN = " · ";
/** The server names a connection's model "Grok 4.7 · OpenRouter". */
function split(model: ListedModel): readonly [string, string] {
	const at = model.id.startsWith("api/")
		? model.label.lastIndexOf(BETWEEN)
		: -1;
	return at < 0
		? [model.label, ""]
		: [model.label.slice(0, at), model.label.slice(at + BETWEEN.length)];
}

/** A model as the phone shows it: its own name, and its levels in words. */
export function tidied(model: ListedModel): ListedModel {
	const { reasoning } = model;
	if (!reasoning) return { ...model, label: split(model)[0] };
	const [first, ...rest] = reasoning.levels.map(({ id }) => ({
		id,
		label: reasoningLevelLabel(id),
	}));
	return {
		...model,
		label: split(model)[0],
		reasoning: first ? { ...reasoning, levels: [first, ...rest] } : reasoning,
	};
}

/** The runtime a model runs on: only the ChatGPT plan's ids are bare. */
export const harnessOf = (modelId: string) =>
	modelId.includes("/") ? "api" : "codex";

/** The plans first (ChatGPT, Claude, Grok), then what each key or endpoint brings. */
export function modelSections(
	chatgpt: readonly ListedModel[],
	api: readonly ListedModel[],
): ModelSection[] {
	const plan = (
		id: string,
		title: string,
		mark: string,
		models: readonly ListedModel[],
	) => ({
		id,
		title,
		caption: "Your plan",
		mark,
		models: models.map(tidied),
	});
	const onGrokPlan = (model: ListedModel) =>
		split(model)[1] === XAI_SUBSCRIPTION_LABEL;
	const keys = new Map<string, ModelSection>();
	for (const model of api) {
		if (!model.id.startsWith("api/") || onGrokPlan(model)) continue;
		const connection = split(model)[1];
		const maker = makerOf(model.id);
		const id = `key-${maker ?? "custom"}-${connection}`;
		const section = keys.get(id) ?? {
			id,
			title: maker ? (MAKERS[maker] ?? maker) : connection || "Custom",
			caption: maker ? connection || "Your API key" : "Your endpoint",
			mark: markFor(maker),
			models: [],
		};
		keys.set(id, { ...section, models: [...section.models, tidied(model)] });
	}
	return [
		plan("chatgpt", "ChatGPT", "openai", chatgpt),
		plan(
			"claude",
			"Claude",
			"anthropic",
			api.filter(({ id }) => id.startsWith("claude-code/")),
		),
		plan("grok", "Grok", "grok", api.filter(onGrokPlan)),
		...keys.values(),
	].filter(({ models }) => models.length > 0);
}

/** What a computer offers, by the login or key there that brings it. */
export function computerSections(
	models: readonly ListedModel[],
	computer: string,
): ModelSection[] {
	const sections = new Map<string, ModelSection>();
	for (const model of models) {
		const provider = parseLocalRouteId(model.id)?.provider;
		if (!provider) continue;
		const id = `computer-${provider}`;
		const section = sections.get(id) ?? {
			id,
			title: localProviderLabel(provider),
			caption: `On ${computer}`,
			mark: LOCAL_MARKS[provider],
			models: [],
		};
		sections.set(id, { ...section, models: [...section.models, model] });
	}
	return [...sections.values()];
}

/** Models from every source whose name, maker or source has all the words typed. */
export function searchModels(sections: readonly ModelSection[], query: string) {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return sections.flatMap((section) =>
		section.models
			.filter((model) => {
				const said =
					`${model.label} ${section.title} ${section.caption}`.toLowerCase();
				return words.every((word) => said.includes(word));
			})
			.map((model) => ({ section, model })),
	);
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
	/** Until the models are read, having none means nothing. */
	readonly modelsRead: boolean;
}): SendBlocker | null {
	if (input.canSend) return null;
	if (input.blockers.includes("github")) return "github";
	const usable = input.sections.some(({ models }) =>
		models.some(({ id }) => id === input.model?.id),
	);
	if (usable) return null;
	const none = !input.sections.some(({ models }) => models.length);
	return input.blockers[0] ?? (none && input.modelsRead ? "no_model" : null);
}

/** The level a model runs at: the one chosen when it has it, else its own default. */
export function levelOf(model: ListedModel | undefined, chosen: string | null) {
	const reasoning = model?.reasoning;
	if (!reasoning) return undefined;
	const find = (id: string | null) =>
		reasoning.levels.find((level) => level.id === id);
	return find(chosen) ?? find(reasoning.defaultLevelId);
}
