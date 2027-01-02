import { createFileRoute } from "@tanstack/react-router";
import { SITE_ORIGIN, sitePreviewMeta } from "#/features/blog/posts";
import { DownloadPage } from "#/features/landing/download-page";

const TITLE = "Download ytimesy for Mac, iPhone and Android";
const DESCRIPTION =
	"The ytimesy apps for Mac, iPhone and Android: your agents on your computer, in the cloud and on your phone, with your own Claude Code, ChatGPT or API key.";

export const Route = createFileRoute("/download")({
	head: () => ({
		meta: [
			{ title: `${TITLE} · ytimesy` },
			...sitePreviewMeta({
				title: `${TITLE} · ytimesy`,
				description: DESCRIPTION,
				url: `${SITE_ORIGIN}/download`,
			}),
		],
		links: [{ rel: "canonical", href: `${SITE_ORIGIN}/download` }],
	}),
	component: DownloadPage,
});
