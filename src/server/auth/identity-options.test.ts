import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	providers: ["github", "google"] as string[],
	delivery: true,
	turnstile: undefined as { siteKey: string } | undefined,
}));
vi.mock("../config", () => ({ serverConfig: () => ({}) }));
vi.mock("./providers", () => ({
	configuredSocialProviders: () => state.providers,
}));
vi.mock("../adapters/email", () => ({
	authEmailDeliveryConfigured: () => state.delivery,
}));
vi.mock("./turnstile", () => ({ turnstileSettings: () => state.turnstile }));

import { readIdentityOptions } from "./identity-options";

beforeEach(() => {
	state.providers = ["github", "google"];
	state.delivery = true;
	state.turnstile = undefined;
});

it("reads the providers, email delivery and (when set) the Turnstile key", () => {
	expect(readIdentityOptions()).toEqual({
		socialProviders: ["github", "google"],
		emailDelivery: true,
	});
	state.turnstile = { siteKey: "site" };
	state.delivery = false;
	expect(readIdentityOptions()).toEqual({
		socialProviders: ["github", "google"],
		emailDelivery: false,
		turnstileSiteKey: "site",
	});
});
