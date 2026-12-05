/**
 * A computer chat's picker, in the cloud picker's shape: the same rail of
 * makers with the same model lists (api-model-list.ts). The plan-backed
 * sources on the computer (Claude Code, Codex) lead; every maker follows and
 * is usable only when a key on the computer serves it: the maker's own key,
 * or an OpenRouter key, which serves every maker. No key: the section keeps
 * its models, locked. The model request is made by the computer with that
 * key; no row here is ever a cloud route.
 */
import { OFFERED_API_MODELS } from "./api-model-list";
import { AUTHOR_LABELS, matchesModelSearch } from "./browse-models";
import {
	type LocalProvider,
	localProviderLabel,
	localRouteId,
} from "./local-route";
import { localSourceLine, localSourceName } from "./local-sources";

/** The key that serves a maker's own models directly (not OpenRouter's). */
const DIRECT_PROVIDER: Readonly<Record<string, LocalProvider>> = {
	openai: "openai",
	anthropic: "anthropic",
	google: "google",
	"x-ai": "xai",
};

const PLAN_ORDER: readonly LocalProvider[] = [
	"claude-code",
	"codex",
	"acp-antigravity",
	"acp-grok",
];

/** What a model of the computer is, as the picker is given it. */
export type LocalSectionModel = {
	readonly id: string;
	readonly label: string;
	readonly provider: LocalProvider;
};

export type LocalSectionRow = {
	/** The route the row selects; null when no key here serves it (locked). */
	readonly route: string | null;
	readonly label: string;
	/** What the price cell looks up: the catalog id, as the cloud rows do. */
	readonly priceId: string;
	/** The glyph key (ModelProviderLogo), or the plan source's provider. */
	readonly logo: string;
	/** The login or key that serves the row, when it is usable. */
	readonly via: LocalProvider | null;
};

export type LocalSection = {
	/** The rail key: a plan source ("codex") or a maker ("google", "x-ai"). */
	readonly id: string;
	readonly kind: "plan" | "maker";
	readonly name: string;
	/** The plan source's provider (plan sections only). */
	readonly plan: LocalProvider | null;
	/** The one line under the head. */
	readonly line: string;
	readonly locked: boolean;
	readonly rows: readonly LocalSectionRow[];
};

/** "Google", "OpenRouter": the key a section is served by. */
export function localKeyName(provider: LocalProvider): string {
	return localProviderLabel(provider).replace(/\s*\(.*\)$/, "");
}

export function localSections(
	models: readonly LocalSectionModel[],
): LocalSection[] {
	const routes = new Set(models.map((model) => model.id));
	const plans = PLAN_ORDER.filter((provider) =>
		models.some((model) => model.provider === provider),
	).map(
		(provider): LocalSection => ({
			id: provider,
			kind: "plan",
			name: localSourceName(provider),
			plan: provider,
			line: localSourceLine(provider),
			locked: false,
			rows: models
				.filter((model) => model.provider === provider)
				.map((model) => ({
					route: model.id,
					label: model.label,
					priceId: model.id,
					logo: provider,
					via: provider,
				})),
		}),
	);
	const makers = [
		...new Set(OFFERED_API_MODELS.map((model) => model.author)),
	].map((author): LocalSection => {
		const direct = DIRECT_PROVIDER[author];
		const rows = OFFERED_API_MODELS.filter(
			(model) => model.author === author,
		).map((model): LocalSectionRow => {
			const directRoute =
				direct && model.directId ? localRouteId(direct, model.directId) : null;
			const keyRoute = localRouteId("openrouter", model.openRouterId);
			const via: LocalProvider | null =
				direct && directRoute && routes.has(directRoute)
					? direct
					: routes.has(keyRoute)
						? "openrouter"
						: null;
			return {
				route: via === "openrouter" ? keyRoute : via ? directRoute : null,
				label: model.label,
				priceId: model.openRouterId,
				logo: author === "x-ai" ? "grok" : author,
				via,
			};
		});
		const served = rows.find((row) => row.via);
		return {
			id: author,
			kind: "maker",
			name: AUTHOR_LABELS[author] ?? author,
			plan: null,
			line: served?.via
				? `Using your ${localKeyName(served.via)} key`
				: "Needs a key on this computer",
			locked: !served,
			rows,
		};
	});
	return [...plans, ...makers];
}

/**
 * What a search or favorites shows: matching rows of every section, locked
 * ones too (favorites: usable rows only). Without either, sections as given.
 */
export function filterLocalSections(
	sections: readonly LocalSection[],
	options: {
		readonly search: string;
		readonly favorite?: (route: string) => boolean;
	},
): LocalSection[] {
	if (!options.search.trim() && !options.favorite) return [...sections];
	return sections
		.map((section) => ({
			...section,
			rows: section.rows.filter(
				(row) =>
					matchesModelSearch(
						{ label: row.label, author: section.id },
						options.search,
					) &&
					(!options.favorite || (row.route && options.favorite(row.route))),
			),
		}))
		.filter((section) => section.rows.length > 0);
}
