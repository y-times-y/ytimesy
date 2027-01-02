import { createFileRoute } from "@tanstack/react-router";
import { SITE_ORIGIN, sitePreviewMeta } from "#/features/blog/posts";
import { AndroidInstallPage } from "#/features/landing/android-install-page";

const TITLE = "ytimesy for Android";
const DESCRIPTION =
	"Install ytimesy on your Android phone: your coding agents, from your phone.";

/** ytimesy.com/download/android: for the site, the READMEs and the app's own update. */
export const Route = createFileRoute("/download_/android")({
	head: () => ({
		meta: [
			{ title: TITLE },
			...sitePreviewMeta({
				title: TITLE,
				description: DESCRIPTION,
				url: `${SITE_ORIGIN}/download/android`,
			}),
		],
		links: [{ rel: "canonical", href: `${SITE_ORIGIN}/download/android` }],
	}),
	component: AndroidInstallPage,
});
