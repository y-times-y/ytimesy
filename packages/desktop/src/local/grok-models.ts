import type { LocalPlanModel } from "../../../../src/domain/local-route.ts";
import {
	namesGrokModel,
	XAI_API_BASE_URL,
} from "../../../../src/domain/xai-subscription.ts";
import { discoverConnectionModels } from "../../../../src/server/adapters/model-catalog.ts";
import { parseXaiLogin } from "../../../../src/server/jobs/device-xai.ts";
import { createPlanModels } from "./plan-models.ts";

/** A token about to expire is left alone: the next chat renews it. */
const EXPIRY_MARGIN_MS = 60_000;

/** Which Grok models this computer's own xAI login or key has (createPlanModels). */
export function createGrokModels(input: {
	/** The stored key or sign-in ("xai"). */
	readonly key: () => string | undefined;
	readonly readAt: () => number;
	readonly save: (models: readonly LocalPlanModel[]) => void;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
}) {
	return createPlanModels({
		...input,
		usable: (key, now) => {
			const login = parseXaiLogin(key);
			return !login || login.expiresAt >= now + EXPIRY_MARGIN_MS;
		},
		read: async (key) => {
			const models = await discoverConnectionModels(
				{
					provider: "compatible",
					baseUrl: XAI_API_BASE_URL,
					apiKey: parseXaiLogin(key)?.accessToken ?? key,
				},
				input.fetch ?? fetch,
			);
			return namesGrokModel(models)
				? models.map(({ id, label }) => ({ id, label }))
				: [];
		},
	});
}
