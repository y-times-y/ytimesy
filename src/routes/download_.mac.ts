import { createFileRoute } from "@tanstack/react-router";
import { macInstallerRedirect } from "#/features/landing/mac-installer";

/**
 * ytimesy.com/download/mac: the newest Mac installer, for Apple silicon.
 * Redirects to the DMG the update feed's release names, so every link to this
 * address (the site's buttons, the README) stays right with no change per
 * release. A release with one universal installer gives that one.
 */
export const Route = createFileRoute("/download_/mac")({
	server: { handlers: { GET: () => macInstallerRedirect("arm64") } },
});
