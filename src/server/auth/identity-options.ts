import type { IdentityOptions } from "#/domain/identity-providers";
import { authEmailDeliveryConfigured } from "../adapters/email";
import { serverConfig } from "../config";
import { configuredSocialProviders } from "./providers";
import { turnstileSettings } from "./turnstile";

/** What the sign-in card may offer on this deployment (/api/identity/providers, and the server's first page). */
export function readIdentityOptions(): IdentityOptions {
	const turnstile = turnstileSettings();
	return {
		socialProviders: configuredSocialProviders(serverConfig()),
		emailDelivery: authEmailDeliveryConfigured(),
		...(turnstile ? { turnstileSiteKey: turnstile.siteKey } : {}),
	};
}
