import { createFileRoute } from "@tanstack/react-router";
import { BlogIndex } from "#/features/blog/blog-pages";
import { FEED_LINK, SITE_ORIGIN, sitePreviewMeta } from "#/features/blog/posts";

export const Route = createFileRoute("/blog/")({
	head: () => ({
		meta: [
			{ title: "Blog · ytimesy" },
			...sitePreviewMeta({
				title: "Blog · ytimesy",
				description:
					"Notes from the team building ytimesy, a team of coding agents on the plan you already pay for.",
				url: `${SITE_ORIGIN}/blog`,
			}),
		],
		links: [FEED_LINK, { rel: "canonical", href: `${SITE_ORIGIN}/blog` }],
	}),
	component: BlogIndex,
});
