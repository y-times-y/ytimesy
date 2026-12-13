import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { parseCustomizations } from "#/domain/account-customizations";
import {
	readUserCustomizations,
	saveUserCustomizations,
} from "#/server/adapters/user-customizations";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";

/** The account's customizations, as the web applies them. */
export const readMyCustomizationsFn = createServerFn({ method: "GET" }).handler(
	async () =>
		readUserCustomizations((await requireUser(getRequest().headers)).id),
);

/** The desktop app's current customizations, so they follow the person. */
export const saveMyCustomizationsFn = createServerFn({ method: "POST" })
	.validator((data: unknown) => {
		const bundle = parseCustomizations(data);
		if (!bundle) throw new Error("These customizations are too large to keep.");
		return bundle;
	})
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		await saveUserCustomizations(user.id, data);
		return { saved: true };
	});
