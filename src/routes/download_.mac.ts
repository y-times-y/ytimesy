import { createFileRoute } from "@tanstack/react-router";
import { latestDesktopResolver, macDmgUrl } from "#/domain/desktop-latest";
import { DESKTOP_VERSION } from "#/features/landing/desktop-download";

/**
 * ytimesy.com/download/mac: the newest Mac installer. Redirects to the DMG of
 * the version the update feed names, so every link to this address (the site's
 * buttons, the README) stays right with no change per release.
 */
const latest = latestDesktopResolver({
	fetch: (url) => fetch(url, { redirect: "follow" }),
	now: Date.now,
	fallback: DESKTOP_VERSION,
});

export const Route = createFileRoute("/download_/mac")({
	server: {
		handlers: {
			GET: async () =>
				new Response(null, {
					status: 302,
					headers: {
						location: macDmgUrl(await latest()),
						"cache-control": "no-store",
					},
				}),
		},
	},
});
