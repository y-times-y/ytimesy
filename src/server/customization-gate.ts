import {
	CUSTOMIZATION_SETTING,
	customizationEnabledFor,
	customizationMayBeOn,
} from "#/domain/customization-flag";
import { requireUser } from "#/server/auth/auth";

const setting = () => process.env[CUSTOMIZATION_SETTING];

/** Whether this request's person (or a signed-out page) gets customization. */
export async function customizationOnForRequest(
	headers: Headers,
): Promise<boolean> {
	const value = setting();
	if (!customizationMayBeOn(value)) return false;
	if (customizationEnabledFor(value, null)) return true;
	const user = await requireUser(headers).catch(() => null);
	return customizationEnabledFor(value, user);
}

/**
 * The signed-in person, for a customization endpoint; 404 while the flag is
 * off for them (signed out and off for everyone included), as if it did not exist.
 */
export async function requireCustomization(headers: Headers) {
	const value = setting();
	if (!customizationMayBeOn(value))
		throw new Response("Not found", { status: 404 });
	const user = await requireUser(headers);
	if (!customizationEnabledFor(value, user))
		throw new Response("Not found", { status: 404 });
	return user;
}
