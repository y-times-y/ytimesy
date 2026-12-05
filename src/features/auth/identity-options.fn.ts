import { createServerFn } from "@tanstack/react-start";
import type { IdentityOptions } from "#/domain/identity-providers";
import { readIdentityOptions } from "#/server/auth/identity-options";

/**
 * Read once by the root route while the page renders on the server, so the
 * sign-in card has its provider set in the first render instead of showing
 * "Loading sign-in options" and swapping to the form (a layout shift).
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
