import { createFileRoute } from "@tanstack/react-router";
import { IOS_APP_URL } from "#/domain/ios-release";

/** ytimesy.com/download/ios: the iPhone and iPad app, for the site and the READMEs. */
export const Route = createFileRoute("/download_/ios")({
	server: {
		handlers: {
			GET: () =>
				new Response(null, {
					status: 302,
					headers: { location: IOS_APP_URL, "cache-control": "no-store" },
				}),
		},
	},
});
