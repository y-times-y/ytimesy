import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { IDENTITY_OPTIONS_KEY } from "./identity-options";

it("the key the root route seeds is the key the sign-in card reads", () => {
	const client = new QueryClient();
	client.setQueryData(IDENTITY_OPTIONS_KEY, {
		socialProviders: ["github", "google"],
		emailDelivery: true,
	});
	expect(client.getQueryData(["identity-options"])).toEqual({
		socialProviders: ["github", "google"],
		emailDelivery: true,
	});
});
