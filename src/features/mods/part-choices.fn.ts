import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { parsePartChoices } from "#/domain/mod-parts";
import { saveUserPartChoices } from "#/server/adapters/user-customizations";
import { requireCustomization } from "#/server/customization-gate";
import { requireSameOrigin } from "#/server/http";

/**
 * Which mod draws each part, picked in Settings, Mods: kept with the account
 * so every device follows (404 while the customization flag is off).
 */
export const saveMyPartChoicesFn = createServerFn({ method: "POST" })
	.validator((data: unknown) => data)
	.handler(async ({ data }) => {
		// The gate first: while the flag is off the endpoint answers 404 whatever it is sent.
		const user = await requireCustomization(getRequest().headers);
		requireSameOrigin(getRequest());
		await saveUserPartChoices(user.id, parsePartChoices(data));
		return { saved: true };
	});
