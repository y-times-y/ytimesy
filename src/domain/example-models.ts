/**
 * Models for tests to use as "a model the person has", taken from the
 * registry's current (offered) entries. A test that is not about one
 * particular model names its example through here, so retiring or adding a
 * model changes no test that is about something else.
 *
 * Only for tests: product code reads the registry and its derived tables.
 */
import type { ModelTier } from "./model-failover";
import { MODEL_REGISTRY, type RegisteredModel } from "./model-registry";
import { isRetiredModel } from "./retired-model";

type DirectModel = RegisteredModel & { readonly directId: string };

/** Current models of a maker and failover tier that have a direct id, in selector order. */
export function currentModels(
	author: string,
	tier: ModelTier,
): readonly DirectModel[] {
	return MODEL_REGISTRY.filter(
		(model): model is DirectModel =>
			model.author === author &&
			model.fallback?.tier === tier &&
			model.directId !== undefined &&
			!isRetiredModel(model.openRouterId) &&
			!isRetiredModel(model.label),
	);
}

/** One current model of a maker and tier, other than the ids given. */
export function exampleModel(
	author: string,
	tier: ModelTier,
	except: readonly string[] = [],
): DirectModel {
	const found = currentModels(author, tier).find(
		(model) =>
			!except.includes(model.directId) && !except.includes(model.openRouterId),
	);
	if (!found)
		throw new Error(
			`No current ${tier} model of ${author} is left for tests (except ${except.join(", ") || "none"}).`,
		);
	return found;
}
