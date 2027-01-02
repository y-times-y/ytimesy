import { createFileRoute } from "@tanstack/react-router";
import { afterInstall } from "../../../domain/github-install";
import { requireUser } from "../../../server/auth/auth";
import { serverConfig } from "../../../server/config";

/** Where GitHub's installation page leads: back to the app it was opened from. */
export const Route = createFileRoute("/api/github/installed")({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const signedIn = await requireUser(request.headers).then(
					() => true,
					() => false,
				);
				const to = afterInstall(
					new URL(request.url).searchParams.get("state"),
					signedIn,
				);
				return new Response(null, {
					status: 303,
					headers: {
						Location: new URL(to, serverConfig().APP_URL).toString(),
						"Cache-Control": "no-store",
						"Referrer-Policy": "no-referrer",
					},
				});
			},
		},
	},
});
