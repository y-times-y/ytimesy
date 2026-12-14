import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { parsePartChoices } from "#/domain/mod-parts";
import { saveUserPartChoices } from "#/server/adapters/user-customizations";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";

/** Which mod draws each part, picked in Settings, Mods: kept with the account so every device follows. */
export const saveMyPartChoicesFn = createServerFn({ method: "POST" })
	.validator((data: unknown) => parsePartChoices(data))
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		await saveUserPartChoices(user.id, data);
		return { saved: true };
	});
