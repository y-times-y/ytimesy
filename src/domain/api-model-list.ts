/**
 * The API models ytimesy offers (their entries live in model-registry.ts).
 * This list alone decides what the model
 * selector shows; a provider's own catalog never adds models to it. A key
 * unlocks a maker's section, and an entry appears only when that key can
 * actually use it (so a mistyped or unentitled id stays hidden).
 *
 * `author` is the selector section (keys of AUTHOR_LABELS). `openRouterId` is
 * the id through an OpenRouter key; `directId` is the id through that maker's
 * own key (OpenAI, Anthropic and Google directly, the rest through their
 * fixed OpenAI-compatible endpoint). `speeds` are the maker's own faster
 * endpoints, offered through an OpenRouter key only.
 */
import { MODEL_REGISTRY } from "./model-registry";
import { isRetiredModel } from "./retired-model";

export type ApiModelSpeedId = "fast" | "ultrafast";

export type ApiModelSpeed = {
	readonly id: ApiModelSpeedId;
	/** The maker's own tiered OpenRouter endpoints serving this speed. */
	readonly providers: readonly string[];
	/** Price relative to the standard endpoint. */
	readonly priceMultiple: number;
	/**
	 * The maker's own request field for this speed (`service_tier`), when its
	 * direct API offers it; a direct key or plan sends it on each request.
	 */
	readonly serviceTier?: string;
};

export type ListedApiModel = {
	readonly author: string;
	readonly label: string;
	readonly openRouterId: string;
	readonly directId?: string;
	readonly speeds?: readonly ApiModelSpeed[];
	/**
	 * OpenRouter providers to use instead of the maker's own, for an open-weight
	 * model whose maker's API is not acceptable (DeepSeek's stores data in China).
	 */
	readonly hosts?: readonly string[];
	/** Require OpenRouter's zero-data-retention endpoints. */
	readonly zeroRetention?: boolean;
	/**
	 * The maker prices a whole request higher once its prompt reaches this
	 * many tokens. The route runs its full window by default (as benchmarks
	 * ran); staying under this tier is the opt-in choice
	 * (context-window-option.ts).
	 */
	readonly longContext?: ApiLongContextTier;
};

export type ApiLongContextTier = {
	readonly threshold: number;
	/** What staying under the tier saves, from the maker's pricing page. */
	readonly note: string;
};

/**
 * The listed models, from the registry (model-registry.ts): add a model
 * there, never here.
 */
export const API_MODEL_LIST: readonly ListedApiModel[] = MODEL_REGISTRY.map(
	({
		contextWindow: _contextWindow,
		imageInput: _imageInput,
		price: _price,
		scheduledPrices: _scheduledPrices,
		fallback: _fallback,
		planSlug: _planSlug,
		planMinClientVersion: _planMinClientVersion,
		...listed
	}) => listed,
);

/**
 * What the pickers may offer: API_MODEL_LIST minus retired models (Fable 5.1).
 * The retired entries stay in API_MODEL_LIST so chats that used them keep
 * their label, speeds, long-context tier and failover equivalence.
 */
export const OFFERED_API_MODELS: readonly ListedApiModel[] =
	API_MODEL_LIST.filter(
		(model) =>
			!isRetiredModel(model.openRouterId) &&
			!isRetiredModel(model.directId) &&
			!isRetiredModel(model.label),
	);

/** Selector sections in list order. */
export function apiModelSections(): readonly string[] {
	return [...new Set(OFFERED_API_MODELS.map((model) => model.author))];
}

/**
 * Each maker's own OpenRouter providers. OpenRouter requests are pinned to
 * these with fallbacks off, so a listed model never runs on a third-party
 * host (or a third party's quantization) even through an OpenRouter key.
 */
const OFFICIAL_OPENROUTER_PROVIDERS: Readonly<
	Record<string, readonly string[]>
> = {
	openai: ["openai"],
	anthropic: ["anthropic"],
	google: ["google-ai-studio", "google-vertex"],
	"x-ai": ["xai"],
	meta: ["meta"],
	"z-ai": ["z-ai"],
	moonshotai: ["moonshotai"],
	qwen: ["alibaba"],
};

/** The OpenRouter catalog id of a listed model, by either of its ids. */
export function listedOpenRouterId(modelId: string): string | undefined {
	return API_MODEL_LIST.find(
		(model) => model.openRouterId === modelId || model.directId === modelId,
	)?.openRouterId;
}

/** The faster speeds a listed OpenRouter model offers, empty when none. */
export function apiModelSpeeds(openRouterId: string): readonly ApiModelSpeed[] {
	return (
		API_MODEL_LIST.find((model) => model.openRouterId === openRouterId)
			?.speeds ?? []
	);
}

/** The faster speeds a listed model offers on its maker's own API (a request field). */
export function directApiModelSpeeds(
	directId: string,
): readonly ApiModelSpeed[] {
	return (
		API_MODEL_LIST.find((model) => model.directId === directId)?.speeds ?? []
	).filter((speed) => speed.serviceTier !== undefined);
}

/**
 * Where a listed OpenRouter model may run at a speed, or null when the model
 * is not listed or does not offer that speed. Standard speed uses the maker's
 * base providers (or the entry's approved hosts), which never match a tiered
 * endpoint.
 */
export function openRouterRouting(
	openRouterId: string,
	speed?: ApiModelSpeedId,
): { only: readonly string[]; zdr: boolean } | null {
	const entry = API_MODEL_LIST.find(
		(model) => model.openRouterId === openRouterId,
	);
	if (!entry) return null;
	const only = speed
		? entry.speeds?.find((tier) => tier.id === speed)?.providers
		: (entry.hosts ?? OFFICIAL_OPENROUTER_PROVIDERS[entry.author]);
	return only ? { only, zdr: entry.zeroRetention === true } : null;
}

/** A listed model's long-context price tier, by either of its ids. */
export function apiLongContextTier(
	modelId: string,
): ApiLongContextTier | undefined {
	return API_MODEL_LIST.find(
		(model) => model.openRouterId === modelId || model.directId === modelId,
	)?.longContext;
}
