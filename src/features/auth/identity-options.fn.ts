import { createServerFn } from "@tanstack/react-start";
import type { IdentityOptions } from "#/domain/identity-providers";
import { readIdentityOptions } from "#/server/auth/identity-options";

/**
 * Read once by the root route while the page renders on the server, so the
 * sign-in card has its providers (GitHub and Google with their icons) in the
 * first paint instead of popping in after /api/identity/providers loads.
 */
export const readIdentityOptionsFn = createServerFn({ method: "GET" }).handler(
	async (): Promise<IdentityOptions | null> => {
		try {
			return readIdentityOptions();
		} catch {
			// The page still renders; the card then asks the API, as before.
			return null;
		}
	},
);
