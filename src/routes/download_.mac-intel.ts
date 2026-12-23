import { createFileRoute } from "@tanstack/react-router";
import { macInstallerRedirect } from "#/features/landing/mac-installer";

/**
 * ytimesy.com/download/mac-intel: the newest installer for an Intel Mac
 * (download_.mac.ts).
 */
export const Route = createFileRoute("/download_/mac-intel")({
	server: { handlers: { GET: () => macInstallerRedirect("x64") } },
});
