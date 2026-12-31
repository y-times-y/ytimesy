import type { LocalPlanModel } from "../../../../src/domain/local-route.ts";
import {
	namesGrokModel,
	XAI_API_BASE_URL,
} from "../../../../src/domain/xai-subscription.ts";
import { discoverConnectionModels } from "../../../../src/server/adapters/model-catalog.ts";
import { parseXaiLogin } from "../../../../src/server/jobs/device-xai.ts";

const DAY_MS = 24 * 60 * 60_000;
/** A token about to expire is left alone: the next chat renews it. */
const EXPIRY_MARGIN_MS = 60_000;

/**
 * Which Grok models this computer's own xAI login or key has, asked of xAI
 * about once a day. It only ever uses a token that still works and never
 * renews one: the chat runner renews the sign-in, and two renewals at once
 * could end it. A failed or empty answer keeps the list as it was.
 */
export function createGrokModels(input: {
	/** The stored key or sign-in ("xai"). */
	readonly key: () => string | undefined;
	readonly readAt: () => number;
	readonly save: (models: readonly LocalPlanModel[]) => void;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
}) {
	const now = input.now ?? Date.now;
	/** The last attempt, failed ones too. */
	let triedAt = 0;
	return {
		async refresh(options: { readonly now?: boolean } = {}): Promise<void> {
			const key = input.key();
			if (!key) return;
			const at = now();
			if (!options.now && at - Math.max(triedAt, input.readAt()) < DAY_MS)
				return;
			const login = parseXaiLogin(key);
			if (login && login.expiresAt < at + EXPIRY_MARGIN_MS) return;
			triedAt = at;
			try {
				const models = await discoverConnectionModels(
					{
						provider: "compatible",
						baseUrl: XAI_API_BASE_URL,
						apiKey: login?.accessToken ?? key,
					},
					input.fetch ?? fetch,
				);
				// The login may have changed while xAI answered.
				if (namesGrokModel(models) && sameLogin(input.key(), key))
					input.save(models.map(({ id, label }) => ({ id, label })));
			} catch {
				// The picker keeps the models it last read.
			}
		},
	};
}

/** The same stored value (a renewed token means asking again another day is fine). */
function sameLogin(current: string | undefined, asked: string) {
	return current === asked;
}
