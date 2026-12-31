import type { LocalPlanModel } from "../../../../src/domain/local-route.ts";

const DAY_MS = 24 * 60 * 60_000;

/**
 * A login's own model list, asked of its provider about once a day. `read`
 * must only use a token that still works and never renew one: the chat runner
 * renews the sign-in, and two renewals at once could end it. A failed or
 * empty answer keeps the list as it was.
 */
export function createPlanModels(input: {
	/** The stored key or sign-in. */
	readonly key: () => string | undefined;
	/** When the list was last read (epoch ms); 0 when never. */
	readonly readAt: () => number;
	readonly save: (models: readonly LocalPlanModel[]) => void;
	/** Whether this key can be used now, without renewing it. */
	readonly usable: (key: string, now: number) => boolean;
	readonly read: (key: string) => Promise<readonly LocalPlanModel[]>;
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
			try {
				if (!input.usable(key, at)) return;
				triedAt = at;
				const models = await input.read(key);
				// The login may have changed while the provider answered.
				if (models.length && input.key() === key) input.save(models);
			} catch {
				// The picker keeps the models it last read.
			}
		},
	};
}
