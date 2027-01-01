import { createFileRoute } from "@tanstack/react-router";
import { ANDROID_BUILD, androidApkUrl } from "#/domain/android-release";

/** ytimesy.com/download/android: the newest Android app, for the site and for the app's own update. */
export const Route = createFileRoute("/download_/android")({
	server: {
		handlers: {
			GET: () =>
				new Response(null, {
					status: 302,
					headers: {
						location: androidApkUrl(ANDROID_BUILD),
						"cache-control": "no-store",
					},
				}),
		},
	},
});
