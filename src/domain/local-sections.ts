/**
 * A computer chat's picker, in the cloud picker's shape: the same rail of
 * makers with the same model lists (api-model-list.ts). The plan-backed
 * sources on the computer (Claude Code, Codex) lead; every maker follows and
 * is usable only when a key on the computer serves it: the maker's own key,
 * or an OpenRouter key, which serves every maker. No key: the section keeps
 * its models, locked. The model request is made by the computer with that
 * key; no row here is ever a cloud route.
 */
import { CURRENT_API_MODELS, OFFERED_API_MODELS } from "./api-model-list";
import { AUTHOR_LABELS, matchesModelSearch } from "./browse-models";
import { modelNeedsCliUpdate } from "./cli-model-requirements";
import type { CliId } from "./cli-tools";
import { LOCAL_SERVERS } from "./local-model-server";
import {
	type LocalProvider,
	localProviderLabel,
	localRouteId,
	parseLocalRouteId,
} from "./local-route";
import { localSourceLine, localSourceName } from "./local-sources";

/** The key that serves a maker's own models directly (not OpenRouter's). */
const DIRECT_PROVIDER: Readonly<Record<string, LocalProvider>> = {
	openai: "openai",
	anthropic: "anthropic",
	google: "google",
	"x-ai": "xai",
};

const PLAN_ORDER: readonly LocalProvider[] = ["claude-code", "codex"];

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
	/**
	 * The installed CLI is older than this model needs: the row is locked
	 * until the CLI is updated (cli-model-requirements.ts).
	 */
	readonly needsCliUpdate?: {
		readonly cli: CliId;
		readonly minimum: string;
	};
};

export type LocalSection = {
	/** The rail key: a plan source ("codex"), a local server ("ollama") or a maker ("google", "x-ai"). */
	readonly id: string;
	readonly kind: "plan" | "maker" | "server";
	readonly name: string;
	/** The plan source's provider (plan sections only). */
	readonly plan: LocalProvider | null;
	/** The one line under the head. */
	readonly line: string;
	readonly locked: boolean;
	readonly rows: readonly LocalSectionRow[];
};

/** The model id inside a `local/<provider>/<model>` route. */
function localModelIdOf(route: string) {
	return parseLocalRouteId(route)?.modelId ?? route;
}

/** The copy of a locked row and the update that unlocks it. */
export const CLI_UPDATE_ROW_COPY = "Needs a newer Claude Code";

/** Rows the installed CLI is too old for, across sections. */
export function sectionsNeedingCliUpdate(
	sections: readonly LocalSection[],
): LocalSectionRow[] {
	return sections.flatMap((section) =>
		section.rows.filter((row) => row.needsCliUpdate),
	);
}

/** "Google", "OpenRouter": the key a section is served by. */
export function localKeyName(provider: LocalProvider): string {
	return localProviderLabel(provider).replace(/\s*\(.*\)$/, "");
}

export function localSections(
	models: readonly LocalSectionModel[],
	options: {
		/** The Claude Code CLI's installed version, once read (null or absent: nothing is locked). */
		readonly claudeCodeVersion?: string | null;
	} = {},
): LocalSection[] {
	const routes = new Set(models.map((model) => model.id));
	const plans = PLAN_ORDER.filter((provider) =>
		models.some((model) => model.provider === provider),
	).map(
		(provider): LocalSection => ({
			id: provider,
			kind: "plan",
			name: provider === "codex" ? "Codex" : "Claude Code",
			plan: provider,
			line: localSourceLine(provider),
			locked: false,
			rows: models
				.filter((model) => model.provider === provider)
				.map((model): LocalSectionRow => {
					const minimum =
						provider === "claude-code"
							? modelNeedsCliUpdate(
									provider,
									localModelIdOf(model.id),
									options.claudeCodeVersion,
								)
							: null;
					return {
						route: model.id,
						label: model.label,
						priceId: model.id,
						logo: provider,
						via: provider,
						...(minimum ? { needsCliUpdate: { cli: "claude", minimum } } : {}),
					};
				}),
		}),
	);
	const makers = [
		...new Set(OFFERED_API_MODELS.map((model) => model.author)),
	].map((author): LocalSection => {
		const direct = DIRECT_PROVIDER[author];
		const rows = CURRENT_API_MODELS.filter(
			(model) => model.author === author,
		).flatMap((model): LocalSectionRow[] => {
			const directRoute =
				direct && model.directId ? localRouteId(direct, model.directId) : null;
			const keyRoute = localRouteId("openrouter", model.openRouterId);
			const via: LocalProvider | null =
				direct && directRoute && routes.has(directRoute)
					? direct
					: routes.has(keyRoute)
						? "openrouter"
						: null;
			// Only an account that has it is told of a limited-access model.
			if (model.limitedAccess && !via) return [];
			return [
				{
					route: via === "openrouter" ? keyRoute : via ? directRoute : null,
					label: model.label,
					priceId: model.openRouterId,
					logo: author === "x-ai" ? "grok" : author,
					via,
				},
			];
		});
		const served = rows.find((row) => row.via);
		return {
			id: author,
			kind: "maker",
			name: AUTHOR_LABELS[author] ?? author,
			plan: null,
			line: served?.via
				? `Using your ${localKeyName(served.via)} key`
				: "Needs a key",
			locked: !served,
			rows,
		};
	});
	const servers = LOCAL_SERVERS.flatMap((provider): LocalSection[] => {
		const rows = models.filter((model) => model.provider === provider);
		return rows.length
			? [
					{
						id: provider,
						kind: "server",
						name: localSourceName(provider),
						plan: null,
						line: localSourceLine(provider),
						locked: false,
						rows: rows.map((model) => ({
							route: model.id,
							label: model.label,
							priceId: model.id,
							logo: provider,
							via: provider,
						})),
					},
				]
			: [];
	});
	return [...plans, ...servers, ...makers];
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
