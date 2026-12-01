import { createFileRoute } from "@tanstack/react-router";
import { auth } from "#/server/auth/auth";
import { startDesktopSignIn } from "#/server/auth/desktop-sign-in";
import { serverConfig } from "#/server/config";

/**
 * Opened in the user's browser by the desktop app: GitHub's or Google's
 * sign-in for the app (src/domain/desktop-sign-in.ts).
 */
export const Route = createFileRoute("/api/desktop/sign-in")({
	server: {
		handlers: {
			GET: ({ request }) =>
				startDesktopSignIn(
					request,
					serverConfig().APP_URL,
					(input) => auth().api.signInSocial(input),
					serverConfig().BETTER_AUTH_SECRET,
				),
		},
	},
});
