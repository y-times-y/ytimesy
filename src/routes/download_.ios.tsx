import { createFileRoute } from "@tanstack/react-router";
import { SITE_ORIGIN, sitePreviewMeta } from "#/features/blog/posts";
import { IphoneInstallPage } from "#/features/landing/iphone-install-page";

const TITLE = "ytimesy for iPhone and iPad";
const DESCRIPTION =
	"Install ytimesy on your iPhone or iPad: your coding agents, from your phone.";

/** ytimesy.com/download/ios: for the site's buttons and the READMEs. */
export const Route = createFileRoute("/download_/ios")({
	head: () => ({
		meta: [
			{ title: TITLE },
			...sitePreviewMeta({
				title: TITLE,
				description: DESCRIPTION,
				url: `${SITE_ORIGIN}/download/ios`,
			}),
		],
		links: [{ rel: "canonical", href: `${SITE_ORIGIN}/download/ios` }],
	}),
	component: IphoneInstallPage,
});
