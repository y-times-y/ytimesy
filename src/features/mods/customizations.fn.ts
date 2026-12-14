import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { parseCustomizations } from "#/domain/account-customizations";
import {
	readUserCustomizations,
	saveUserCustomizations,
} from "#/server/adapters/user-customizations";
import {
	customizationOnForRequest,
	requireCustomization,
} from "#/server/customization-gate";
import { requireSameOrigin } from "#/server/http";

/** The customization flag for this page load (domain/customization-flag.ts); the root route reads it. */
export const readCustomizationFlagFn = createServerFn({
	method: "GET",
}).handler(async () => customizationOnForRequest(getRequest().headers));

/** The account's customizations, as the web applies them (404 while the flag is off). */
export const readMyCustomizationsFn = createServerFn({ method: "GET" }).handler(
	async () =>
		readUserCustomizations(
			(await requireCustomization(getRequest().headers)).id,
		),
);

/** The desktop app's current customizations, so they follow the person (404 while the flag is off). */
export const saveMyCustomizationsFn = createServerFn({ method: "POST" })
	.validator((data: unknown) => data)
	.handler(async ({ data }) => {
		// The gate first (it only reads the session): while the flag is off the
		// endpoint answers 404 whatever it is sent.
		const user = await requireCustomization(getRequest().headers);
		requireSameOrigin(getRequest());
		const bundle = parseCustomizations(data);
		if (!bundle) throw new Error("These customizations are too large to keep.");
		await saveUserCustomizations(user.id, bundle);
		return { saved: true };
	});
