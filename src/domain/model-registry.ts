/**
 * Every model ytimesy knows, one entry each. Adding a model is one entry
 * here: its ids and speeds (what the selector lists), its list price, its
 * context window, where it stands for failover, and the ChatGPT plan slug
 * that is the same model. The tables the rest of the code reads are derived
 * from this file and hold nothing of their own:
 *
 *   api-model-list.ts        API_MODEL_LIST (selector, routing, speeds)
 *   model-pricing.ts         KNOWN_MODEL_PRICES, SCHEDULED_PRICE_CHANGES
 *   model-context-windows.ts the checked-in limits
 *   model-failover.ts        MODEL_TIERS, SUBSCRIPTION_MODEL_EQUIVALENTS
 *
 * A field is never left out by accident: `price` is a price or an explicit
 * null (cost shows as tokens only, never a guess), and the window and image
 * input are required. tests/model-registry.test.ts holds the rules.
 *
 * Not here, on purpose: a ChatGPT plan's own model list (read live from the
 * account), the Claude Code route's ids and minimum CLI versions
 * (claude-code-route.ts, cli-model-requirements.ts) and retired models
 * (retired-model.ts).
 */
import type {
	ApiLongContextTier,
	ApiModelSpeed,
	ListedApiModel,
} from "./api-model-list";
import type { ModelTier } from "./model-failover";
import type { ModelPrice } from "./model-pricing";

export type ScheduledPrice = {
	/** The first day (UTC, YYYY-MM-DD) the price applies. */
	readonly from: string;
	readonly price: ModelPrice;
};

export type RegisteredModel = ListedApiModel & {
	/** Input plus output tokens the maker's own API accepts. */
	readonly contextWindow: number;
	/** Whether the model reads images. */
	readonly imageInput: boolean;
	/** List price per million tokens; null when none is known (tokens only). */
	readonly price: ModelPrice | null;
	/** Announced list-price changes, each in place of `price` from its date on. */
	readonly scheduledPrices?: readonly ScheduledPrice[];
	/**
	 * Failover: models of one tier stand in for each other, lowest `order`
	 * first. Without it the model only fails over to itself on another
	 * connection.
	 */
	readonly fallback?: { readonly tier: ModelTier; readonly order: number };
	/** The ChatGPT plan (Codex) slug that is this same model. Never guessed. */
	readonly planSlug?: string;
	/**
	 * With planSlug: the oldest Codex client the plan's catalog lists this model
	 * for (its `minimal_client_version`, published in the Codex repository's
	 * models.json and in the live catalog). PINNED_CODEX_CLI_VERSION must be at
	 * least this, or the model is hidden from the plan's picker
	 * (client-version-minimums.test.ts).
	 */
	readonly planMinClientVersion?: string;
};

/** developers.openai.com/api/docs/pricing: "more than 272K input tokens are priced at 2x input and cache rates and 1.5x output for the full request". */
const OPENAI_LONG_CONTEXT: ApiLongContextTier = {
	threshold: 272_000,
	note: "Stays under the 272K price tier (2× input, 1.5× output past it)",
};
/** docs.x.ai/docs/models: prompts reaching 200K are billed at the higher rate ($4/$12 vs $2/$6) for all tokens. */
const XAI_LONG_CONTEXT: ApiLongContextTier = {
	threshold: 200_000,
	note: "Stays under the 200K price tier (2× price past it)",
};

/** docs.x.ai/docs/models/grok-5-beta: prompts reaching 256K are billed at the higher rate ($2/$6 vs $1/$3) for all tokens. */
const GROK_5_LONG_CONTEXT: ApiLongContextTier = {
	threshold: 256_000,
	note: "Stays under the 256K price tier (2× price past it)",
};

const OPENAI_FAST: ApiModelSpeed = {
	id: "fast",
	providers: ["openai/fast"],
	priceMultiple: 2,
};
const OPENAI_ULTRAFAST: ApiModelSpeed = {
	id: "ultrafast",
	providers: ["openai/ultrafast"],
	priceMultiple: 6,
};
const ANTHROPIC_FAST: ApiModelSpeed = {
	id: "fast",
	providers: ["anthropic/fast"],
	priceMultiple: 2,
};
const GOOGLE_PRIORITY: ApiModelSpeed = {
	id: "fast",
	providers: ["google-ai-studio/priority", "google-vertex/global/priority"],
	priceMultiple: 1.8,
};
/** xAI priority processing: 2x the standard price, per xAI's docs. */
const XAI_PRIORITY: ApiModelSpeed = {
	id: "fast",
	providers: ["xai/priority"],
	priceMultiple: 2,
	serviceTier: "priority",
};

/**
 * The models, in selector order. List prices (per million tokens, standard tier, accessed
 * 2026-10-19). A model missing here has no dollar estimate: its cost shows
 * as tokens only, never as a guess. Models served through OpenRouter report
 * their own cost, which wins over this.
 *
 * Sources:
 * - OpenAI: https://developers.openai.com/api/docs/pricing (standard tier;
 *   long context is >272K input tokens per request).
 * - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
 *   (cache write = 5-minute write; Sonnet/Opus 5.5 have no long-context
 *   premium; Haiku 5.5 has a higher tier above 100K prompt tokens).
 * - Google: https://ai.google.dev/gemini-api/docs/pricing (paid tier; no
 *   cache-write price, context-cache storage is billed per hour and not
 *   modelled here; scheduled increases in SCHEDULED_PRICE_CHANGES).
 * - DeepSeek V4.1 Flash: OpenRouter endpoints list for our pinned US hosts
 *   (https://openrouter.ai/api/v1/models/deepseek/deepseek-v4.1-flash/endpoints):
 *   fireworks/us $0.45/$1.80/$0.009, together $0.30/$1.20/$0.006; the
 *   dearer host is used so an estimate never understates.
 * - DeepSeek V4 Pro: DeepSeek's official peak price
 *   (https://api-docs.deepseek.com/quick_start/pricing); OpenRouter's Together
 *   listing was not visible, so this is a reference price (low confidence).
 * - Kimi K3: https://platform.kimi.ai/docs/pricing/chat (5-minute cache write).
 * - GLM 5.3: https://docs.z.ai/guides/overview/pricing.
 *
 * Context windows and image input as openrouter.ai/api/v1/models listed them
 * on 2026-10-28 (context_length and architecture.input_modalities).
 *
 * Notes on single entries:
 * - GPT-6.3 Astra (2026-12-11): Fast mode only, no Ultrafast; the same rates
 *   as GPT-6.2 Astra, cache write is the listed 30-minute price. Its
 *   OpenRouter id, and those of the two GPT-6.2 models, are unverified
 *   (assumed to follow the GPT-6.1 naming pattern).
 * - OpenAI model pages list no cache-write price for Astra and some others:
 *   1.25x input is used, as the other OpenAI entries.
 * - Fable and Mythos 5.2: platform.claude.com pricing tier 8/40; 5.1: tier
 *   10/50. Cache reads are 1/40 of input, writes 1.25x (as the 5.5 models).
 * - Claude Haiku 5.5: prompts over 100K cost $0.50/$2.50 instead of
 *   $0.10/$0.50 per MTok.
 * - Gemini 3.8 Flash, 4 Argon and 4 Carbon are at introductory prices; their
 *   announced increases are in scheduledPrices.
 * - Meta, Z.ai, Moonshot and Qwen are offered through OpenRouter only (no
 *   direct id). DeepSeek is open weights served by US hosts only, never
 *   DeepSeek's own API.
 */
export const MODEL_REGISTRY: readonly RegisteredModel[] = [
	{
		author: "openai",
		label: "GPT-6.3 Astra",
		openRouterId: "openai/gpt-6.3-astra",
		directId: "gpt-6.3-astra",
		speeds: [OPENAI_FAST],
		longContext: OPENAI_LONG_CONTEXT,
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 8,
			output: 40,
			cacheRead: 0.4,
			cacheWrite: 10,
			longContext: {
				aboveInputTokens: 272_000,
				input: 16,
				output: 60,
				cacheRead: 0.8,
				cacheWrite: 20,
			},
		},
		fallback: { tier: "frontier", order: 70 },
		planSlug: "gpt-6.3-astra",
		planMinClientVersion: "0.177.0",
	},
	{
		author: "openai",
		label: "GPT-6.2 Sol",
		openRouterId: "openai/gpt-6.2-sol",
		directId: "gpt-6.2-sol",
		speeds: [OPENAI_FAST, OPENAI_ULTRAFAST],
		longContext: OPENAI_LONG_CONTEXT,
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 2,
			output: 10,
			cacheRead: 0.1,
			cacheWrite: 2.5,
			longContext: {
				aboveInputTokens: 272_000,
				input: 4,
				output: 15,
				cacheRead: 0.2,
				cacheWrite: 5,
			},
		},
		fallback: { tier: "frontier", order: 10 },
		planSlug: "gpt-6.2-sol",
		planMinClientVersion: "0.166.0",
	},
	{
		author: "openai",
		label: "GPT-6.2 Astra",
		openRouterId: "openai/gpt-6.2-astra",
		directId: "gpt-6.2-astra",
		speeds: [OPENAI_FAST, OPENAI_ULTRAFAST],
		longContext: OPENAI_LONG_CONTEXT,
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 8,
			output: 40,
			cacheRead: 0.4,
			cacheWrite: 10,
			longContext: {
				aboveInputTokens: 272_000,
				input: 16,
				output: 60,
				cacheRead: 0.8,
				cacheWrite: 20,
			},
		},
		fallback: { tier: "frontier", order: 80 },
		planSlug: "gpt-6.2-astra",
		planMinClientVersion: "0.166.0",
	},
	{
		author: "openai",
		label: "GPT-6.1 Sol",
		openRouterId: "openai/gpt-6.1-sol",
		directId: "gpt-6.1-sol",
		speeds: [OPENAI_FAST, OPENAI_ULTRAFAST],
		longContext: OPENAI_LONG_CONTEXT,
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 2,
			output: 10,
			cacheRead: 0.1,
			cacheWrite: 2.5,
			longContext: {
				aboveInputTokens: 272_000,
				input: 4,
				output: 15,
				cacheRead: 0.2,
				cacheWrite: 5,
			},
		},
		fallback: { tier: "frontier", order: 20 },
		planSlug: "gpt-6.1-sol",
		planMinClientVersion: "0.153.0",
	},
	{
		author: "openai",
		label: "GPT-6.1 Terra",
		openRouterId: "openai/gpt-6.1-terra",
		directId: "gpt-6.1-terra",
		speeds: [OPENAI_FAST],
		longContext: OPENAI_LONG_CONTEXT,
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 1,
			output: 5,
			cacheRead: 0.05,
			cacheWrite: 1.25,
			longContext: {
				aboveInputTokens: 272_000,
				input: 2,
				output: 7.5,
				cacheRead: 0.1,
				cacheWrite: 2.5,
			},
		},
		fallback: { tier: "balanced", order: 20 },
		planSlug: "gpt-6.1-terra",
		planMinClientVersion: "0.153.0",
	},
	{
		author: "openai",
		label: "GPT-6 Luna",
		openRouterId: "openai/gpt-6-luna",
		directId: "gpt-6-luna",
		speeds: [OPENAI_FAST],
		longContext: OPENAI_LONG_CONTEXT,
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 0.1,
			output: 0.5,
			cacheRead: 0.01,
			cacheWrite: 0.125,
			longContext: {
				aboveInputTokens: 272_000,
				input: 0.2,
				output: 0.75,
				cacheRead: 0.02,
				cacheWrite: 0.25,
			},
		},
		fallback: { tier: "fast", order: 10 },
		planSlug: "gpt-6-luna",
		planMinClientVersion: "0.155.0",
	},
	{
		author: "openai",
		label: "GPT-6 Astra",
		openRouterId: "openai/gpt-6-astra",
		directId: "gpt-6-astra",
		speeds: [OPENAI_FAST, OPENAI_ULTRAFAST],
		longContext: OPENAI_LONG_CONTEXT,
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 10,
			output: 50,
			cacheRead: 1,
			cacheWrite: 12.5,
			longContext: {
				aboveInputTokens: 272_000,
				input: 20,
				output: 75,
				cacheRead: 2,
				cacheWrite: 25,
			},
		},
		planSlug: "gpt-6-astra",
		planMinClientVersion: "0.153.0",
	},
	{
		author: "anthropic",
		label: "Claude Opus 5.6",
		openRouterId: "anthropic/claude-opus-5.6",
		directId: "claude-opus-5-6",
		contextWindow: 1_000_000,
		imageInput: true,
		price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
		fallback: { tier: "frontier", order: 110 },
	},
	{
		author: "anthropic",
		label: "Claude Sonnet 5.6",
		openRouterId: "anthropic/claude-sonnet-5.6",
		directId: "claude-sonnet-5-6",
		contextWindow: 1_000_000,
		imageInput: true,
		price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
		fallback: { tier: "balanced", order: 50 },
	},
	{
		author: "anthropic",
		label: "Claude Opus 5.5",
		openRouterId: "anthropic/claude-opus-5.5",
		directId: "claude-opus-5-5",
		speeds: [ANTHROPIC_FAST],
		contextWindow: 1_000_000,
		imageInput: true,
		price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
		fallback: { tier: "frontier", order: 30 },
	},
	{
		author: "anthropic",
		label: "Claude Sonnet 5.5",
		openRouterId: "anthropic/claude-sonnet-5.5",
		directId: "claude-sonnet-5-5",
		contextWindow: 1_000_000,
		imageInput: true,
		price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
		fallback: { tier: "balanced", order: 10 },
	},
	{
		author: "anthropic",
		label: "Claude Haiku 5.5",
		openRouterId: "anthropic/claude-haiku-5.5",
		directId: "claude-haiku-5-5",
		longContext: {
			threshold: 100_000,
			note: "Stays under the 100K price tier (5× price past it)",
		},
		contextWindow: 1_000_000,
		imageInput: true,
		price: {
			input: 0.1,
			output: 0.5,
			cacheRead: 0.01,
			cacheWrite: 0.125,
			longContext: {
				aboveInputTokens: 100_000,
				input: 0.5,
				output: 2.5,
				cacheRead: 0.05,
				cacheWrite: 0.625,
			},
		},
		fallback: { tier: "fast", order: 20 },
	},
	{
		author: "anthropic",
		label: "Claude Fable 5.2",
		openRouterId: "anthropic/claude-fable-5.2",
		directId: "claude-fable-5-2",
		contextWindow: 1_000_000,
		imageInput: true,
		price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
	},
	{
		author: "anthropic",
		label: "Claude Fable 5.1",
		openRouterId: "anthropic/claude-fable-5.1",
		directId: "claude-fable-5-1",
		contextWindow: 1_000_000,
		imageInput: true,
		price: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
	},
	{
		author: "anthropic",
		label: "Claude Mythos 5.2",
		openRouterId: "anthropic/claude-mythos-5.2",
		directId: "claude-mythos-5-2",
		contextWindow: 1_000_000,
		imageInput: true,
		price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
	},
	{
		author: "google",
		label: "Gemini 4 Carbon",
		openRouterId: "google/gemini-4-carbon",
		directId: "gemini-4-carbon",
		speeds: [GOOGLE_PRIORITY],
		contextWindow: 1_048_576,
		imageInput: true,
		price: { input: 2, output: 10, cacheRead: 0.1 },
		scheduledPrices: [
			{ from: "2026-12-01", price: { input: 4, output: 20, cacheRead: 0.2 } },
		],
		fallback: { tier: "frontier", order: 40 },
	},
	{
		author: "google",
		label: "Gemini 4 Neon",
		openRouterId: "google/gemini-4-neon",
		directId: "gemini-4-neon",
		speeds: [GOOGLE_PRIORITY],
		contextWindow: 1_048_576,
		imageInput: true,
		price: { input: 3, output: 15, cacheRead: 0.15 },
		fallback: { tier: "frontier", order: 50 },
	},
	{
		author: "google",
		label: "Gemini 4 Hydrogen",
		openRouterId: "google/gemini-4-hydrogen",
		directId: "gemini-4-hydrogen",
		speeds: [GOOGLE_PRIORITY],
		contextWindow: 1_048_576,
		imageInput: true,
		price: { input: 1.5, output: 7.5, cacheRead: 0.075 },
		fallback: { tier: "balanced", order: 30 },
	},
	{
		author: "google",
		label: "Gemini 4 Argon",
		openRouterId: "google/gemini-4-argon",
		directId: "gemini-4-argon",
		speeds: [GOOGLE_PRIORITY],
		contextWindow: 1_048_576,
		imageInput: true,
		price: { input: 2, output: 10, cacheRead: 0.1 },
		scheduledPrices: [
			{ from: "2026-12-01", price: { input: 4, output: 20, cacheRead: 0.2 } },
		],
		fallback: { tier: "frontier", order: 60 },
	},
	{
		author: "google",
		label: "Gemini 3.8 Flash",
		openRouterId: "google/gemini-3.8-flash",
		directId: "gemini-3.8-flash",
		speeds: [GOOGLE_PRIORITY],
		contextWindow: 1_048_576,
		imageInput: true,
		price: { input: 0.75, output: 3.75, cacheRead: 0.075 },
		scheduledPrices: [
			{
				from: "2027-01-01",
				price: { input: 1.5, output: 7.5, cacheRead: 0.15 },
			},
		],
		fallback: { tier: "fast", order: 30 },
	},
	{
		author: "google",
		label: "Gemini 3.7 Flash",
		openRouterId: "google/gemini-3.7-flash",
		directId: "gemini-3.7-flash",
		speeds: [GOOGLE_PRIORITY],
		contextWindow: 1_048_576,
		imageInput: true,
		price: null,
		fallback: { tier: "fast", order: 40 },
	},
	{
		// In beta for some accounts only. When it opens to everyone, remove
		// `limitedAccess`: that is the whole change.
		author: "x-ai",
		label: "Grok 5 Beta",
		openRouterId: "x-ai/grok-5-beta",
		directId: "grok-5-beta",
		limitedAccess: true,
		longContext: GROK_5_LONG_CONTEXT,
		contextWindow: 576_000,
		imageInput: true,
		price: {
			input: 1,
			output: 3,
			cacheRead: 0.1,
			longContext: {
				aboveInputTokens: 256_000,
				input: 2,
				output: 6,
				cacheRead: 0.2,
			},
		},
	},
	{
		author: "x-ai",
		label: "Grok 4.7",
		openRouterId: "x-ai/grok-4.7",
		directId: "grok-4.7",
		speeds: [XAI_PRIORITY],
		longContext: XAI_LONG_CONTEXT,
		contextWindow: 500_000,
		imageInput: true,
		price: null,
		fallback: { tier: "frontier", order: 100 },
	},
	{
		author: "x-ai",
		label: "Grok 4.6",
		openRouterId: "x-ai/grok-4.6",
		directId: "grok-4.6",
		speeds: [XAI_PRIORITY],
		longContext: XAI_LONG_CONTEXT,
		contextWindow: 500_000,
		imageInput: true,
		price: null,
		fallback: { tier: "balanced", order: 40 },
	},
	{
		author: "meta",
		label: "Muse Wonder",
		openRouterId: "meta/muse-wonder",
		contextWindow: 1_048_576,
		imageInput: true,
		price: null,
	},
	{
		author: "meta",
		label: "Muse Spark 1.3",
		openRouterId: "meta/muse-spark-1.3",
		contextWindow: 1_048_576,
		imageInput: true,
		price: null,
	},
	{
		author: "deepseek",
		label: "DeepSeek V4.1 Flash (US-hosted)",
		openRouterId: "deepseek/deepseek-v4.1-flash",
		hosts: ["fireworks/us", "together"],
		zeroRetention: true,
		contextWindow: 1_048_576,
		imageInput: true,
		price: { input: 0.45, output: 1.8, cacheRead: 0.009 },
	},
	{
		author: "deepseek",
		label: "DeepSeek V4 Pro (US-hosted)",
		openRouterId: "deepseek/deepseek-v4-pro-0813",
		hosts: ["together"],
		contextWindow: 1_048_576,
		imageInput: false,
		price: { input: 1.32, output: 3.96, cacheRead: 0.044 },
	},
	{
		author: "z-ai",
		label: "GLM 5.3",
		openRouterId: "z-ai/glm-5.3",
		contextWindow: 1_048_576,
		imageInput: false,
		price: { input: 1.4, output: 4.4, cacheRead: 0.26 },
	},
	{
		author: "moonshotai",
		label: "Kimi K3",
		openRouterId: "moonshotai/kimi-k3",
		contextWindow: 1_048_576,
		imageInput: true,
		price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 },
	},
	{
		author: "qwen",
		label: "Qwen 3.8 Max",
		openRouterId: "qwen/qwen3.8-max-prime",
		contextWindow: 1_000_000,
		imageInput: true,
		price: null,
	},
];

/**
 * Models a route can name that the selector does not list (benchmark and
 * older routes): their price and limits are known all the same.
 */
export const ROUTE_ONLY_MODELS: readonly {
	readonly openRouterId: string;
	readonly contextWindow: number;
	readonly imageInput: boolean;
	readonly price: ModelPrice | null;
}[] = [
	{
		openRouterId: "openai/gpt-6-sol",
		contextWindow: 1_050_000,
		imageInput: true,
		price: {
			input: 2,
			output: 10,
			cacheRead: 0.2,
			cacheWrite: 2.5,
			longContext: {
				aboveInputTokens: 272_000,
				input: 4,
				output: 15,
				cacheRead: 0.4,
				cacheWrite: 5,
			},
		},
	},
	{
		openRouterId: "openai/gpt-5.6-sol",
		contextWindow: 1_050_000,
		imageInput: true,
		price: null,
	},
	{
		openRouterId: "openai/gpt-5.6-luna",
		contextWindow: 1_050_000,
		imageInput: true,
		price: null,
	},
];
