import { createFileRoute } from "@tanstack/react-router";
import { BashPost } from "#/features/blog/blog-pages";
import {
	FEED_LINK,
	BASH_POST as POST,
	SITE_ORIGIN,
	sitePreviewMeta,
} from "#/features/blog/posts";

export const Route = createFileRoute("/blog/bash-only")({
	head: () => ({
		meta: [
			{ title: POST.title },
			...sitePreviewMeta({
				title: POST.title,
				description: POST.description,
				url: `${SITE_ORIGIN}${POST.path}`,
				image: POST.banner,
				imageAlt: POST.bannerAlt,
			}),
			{ property: "og:type", content: "article" },
		],
		links: [
			FEED_LINK,
			{ rel: "canonical", href: `${SITE_ORIGIN}${POST.path}` },
		],
	}),
	component: BashPost,
});
