import type { LocalPlanModel } from "../../../../src/domain/local-route.ts";
import {
	codexAccessTokenExpiresAt,
	managedAuth,
} from "../../../../src/server/auth/codex-managed-auth.ts";
import { codexPlanModels } from "../../../../src/server/jobs/device-codex.ts";
import { createPlanModels } from "./plan-models.ts";

/** deviceCodexAccess renews a token with less than five minutes left; this stays clear of it. */
const EXPIRY_MARGIN_MS = 6 * 60_000;

const neverRenew = async (): Promise<never> => {
	throw new Error("The ChatGPT sign-in is not renewed to read its models.");
};

/** Which models this computer's ChatGPT plan has, while the app stays open (createPlanModels). */
export function createCodexModels(input: {
	/** The stored sign-in ("codex"). */
	readonly key: () => string | undefined;
	readonly readAt: () => number;
	readonly save: (models: readonly LocalPlanModel[]) => void;
	readonly fetch: () => typeof fetch;
	readonly now?: () => number;
}) {
	return createPlanModels({
		...input,
		usable: (key, now) =>
			codexAccessTokenExpiresAt(managedAuth(JSON.parse(key))) >=
			now + EXPIRY_MARGIN_MS,
		read: (key) =>
			codexPlanModels(
				JSON.parse(key),
				async () => {},
				input.fetch(),
				neverRenew,
			),
	});
}
