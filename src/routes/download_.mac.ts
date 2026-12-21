import { createFileRoute } from "@tanstack/react-router";
import { latestDesktopResolver, macDmgUrl } from "#/domain/desktop-latest";
import { DESKTOP_RELEASES_URL } from "#/features/landing/desktop-download";

/**
 * ytimesy.com/download/mac: the newest Mac installer. Redirects to the DMG of
 * the version the update feed names, so every link to this address (the site's
 * buttons, the README) stays right with no change per release.
 */
const latest = latestDesktopResolver({
	fetch: (url) => fetch(url, { redirect: "follow" }),
	now: Date.now,
	// No version constant to go stale: while the feed has never been read, the
	// releases page is the answer.
	fallback: null,
});

export const Route = createFileRoute("/download_/mac")({
	server: {
		handlers: {
			GET: async () => {
				const version = await latest();
				return new Response(null, {
					status: 302,
					headers: {
						location: version ? macDmgUrl(version) : DESKTOP_RELEASES_URL,
						"cache-control": "no-store",
					},
				});
			},
		},
	},
});
