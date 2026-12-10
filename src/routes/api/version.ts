import { createFileRoute } from "@tanstack/react-router";
import { versionBody } from "#/server/version-body";
import { BUILD_ID } from "../../lib/build-id";

/**
 * The build this Worker runs. Open tabs compare it with their own to reload
 * onto a new deploy (features/app/new-build-reload.ts), and the production
 * deploy's smoke check reads it to confirm the new version is serving. It
 * also carries the desktop app's version policy (minimum supported version
 * and the latest of each channel, docs/desktop-versioning.md). Public and
 * cheap: no session, no database; the desktop app asks at start and every
 * four hours.
 */
export const Route = createFileRoute("/api/version")({
	server: {
		handlers: {
			GET: () =>
				Response.json(versionBody(BUILD_ID, process.env), {
					headers: { "Cache-Control": "no-store" },
				}),
		},
	},
});
