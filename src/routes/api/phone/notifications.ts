import { createFileRoute } from "@tanstack/react-router";
import { phoneRegistration } from "../../../domain/phone-notifications";
import { registerPhone } from "../../../server/adapters/phone-notifications";
import { readSession } from "../../../server/auth/auth";
import { endpoint, requireSameOrigin } from "../../../server/http";

export const Route = createFileRoute("/api/phone/notifications")({
	server: {
		handlers: {
			/** The phone app's push token and which notifications it wants. */
			PUT: ({ request }) =>
				endpoint(async () => {
					requireSameOrigin(request);
					const signedIn = await readSession(request.headers);
					if (!signedIn)
						throw new Response("Sign in required", { status: 401 });
					await registerPhone(
						signedIn.session,
						phoneRegistration.parse(await request.json()),
					);
					return { registered: true };
				}),
		},
	},
});
