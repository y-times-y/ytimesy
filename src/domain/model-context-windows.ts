import { pricedModelId } from "./model-pricing";
import { MODEL_REGISTRY, ROUTE_ONLY_MODELS } from "./model-registry";

type KnownModelLimits = {
	/** Input plus output tokens the maker's own API accepts. */
	readonly contextWindow: number;
	/** Whether the model reads images. */
	readonly imageInput: boolean;
};

/**
 * Context windows of the models ytimesy routes, from the registry
 * (model-registry.ts: the listed models and the route-only ones), keyed by
 * the bare model id. A catalog outage must not shrink a run's budget to the
 * unknown-window guess, and a run must not depend on a third-party catalog
 * being reachable, so these are used before the public catalog and whenever
 * an owner-authenticated lookup fails. A route that serves a model with a
 * smaller window (Bedrock's Claude, 200K) states it explicitly.
 */
const KNOWN_MODEL_LIMITS: Readonly<Record<string, KnownModelLimits>> =
	Object.fromEntries(
		[...MODEL_REGISTRY, ...ROUTE_ONLY_MODELS].map((model) => [
			model.openRouterId.replace(/^[\w-]+\//, ""),
			{ contextWindow: model.contextWindow, imageInput: model.imageInput },
		]),
	);

/**
 * The checked-in limits of a routed model by any of its ids: the maker's
 * (gpt-6-astra, claude-opus-5-5), OpenRouter's (openai/gpt-6-astra) or
 * Bedrock's (global.openai.gpt-6-astra). Undefined for anything else; an
 * unlisted variant (a -pro, a custom name) is never guessed from its family.
 */
export function knownModelLimits(
	modelId: string,
): KnownModelLimits | undefined {
	const bare = pricedModelId(modelId)
		.replace(/:[\w-]+$/, "")
		.replace(/^[\w-]+\//, "");
	return Object.hasOwn(KNOWN_MODEL_LIMITS, bare)
		? KNOWN_MODEL_LIMITS[bare]
		: undefined;
}
