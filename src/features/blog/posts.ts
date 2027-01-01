import { HARNESS_POST_PATH } from "#/features/landing/landing-facts";

/** The site's public address, for links that leave the page (og:image, canonical). */
export const SITE_ORIGIN = "https://ytimesy.com";

/** The blog's RSS feed (server/web/blog-feed.ts), and the tag that lets readers find it. */
export const FEED_PATH = "/rss.xml";
export const FEED_LINK = {
	rel: "alternate",
	type: "application/rss+xml",
	title: "ytimesy blog",
	href: FEED_PATH,
};

export type BlogPost = {
	path: string;
	title: string;
	/** ISO date, and how the post itself prints it. */
	date: string;
	dateLabel: string;
	description: string;
	banner: string;
	bannerAlt: string;
};

export const HARNESS_POST: BlogPost = {
	path: HARNESS_POST_PATH,
	title: "Introducing ytimesy harness 1.0",
	date: "2026-11-01",
	dateLabel: "11.01.26",
	description:
		"ytimesy scores 58.5% on Terminal-Bench 4.0 with GPT-6 Astra, and how its harness works: the lead agent and its tools, code mode, subagents, background commands and the clean-copy check.",
	banner: `${HARNESS_POST_PATH}/banner.jpg`,
	bannerAlt:
		"ytimesy: 58.5% on Terminal-Bench 4.0 with GPT-6 Astra at xhigh, against Codex at 58.2% with GPT-6 Astra max and 57.9% with GPT-6 Astra xhigh.",
};

export const BASH_POST: BlogPost = {
	path: "/blog/bash-only",
	title: "Bash is the only tool a coding agent needs",
	date: "2026-12-25",
	dateLabel: "12.25.26",
	description:
		"I took read, write and edit away from GPT and Claude. All 240 runs passed, on up to 38% fewer input tokens. Opus 5.6 had already stopped using the edit tool.",
	banner: "/blog/bash-only/banner.jpg",
	bannerAlt:
		"Given every tool, they picked bash. Given only bash, they used fewer tokens: 38% fewer for GPT-6 Astra, 33% for GPT-6.3 Astra, 21% for Opus 5.5 and 20% for Opus 5.6.",
};

/** Newest first. */
export const BLOG_POSTS: readonly BlogPost[] = [BASH_POST, HARNESS_POST];

/** Link-preview tags (Open Graph and X) with the harness post's banner as the card. */
export function sitePreviewMeta({
	title,
	description,
	url,
	image: imagePath = HARNESS_POST.banner,
	imageAlt = HARNESS_POST.bannerAlt,
}: {
	title: string;
	description: string;
	url: string;
	/** A 2400 x 1260 card under public/; the harness post's banner by default. */
	image?: string;
	imageAlt?: string;
}) {
	const image = `${SITE_ORIGIN}${imagePath}`;
	return [
		{ name: "description", content: description },
		{ property: "og:type", content: "website" },
		{ property: "og:site_name", content: "ytimesy" },
		{ property: "og:title", content: title },
		{ property: "og:description", content: description },
		{ property: "og:url", content: url },
		{ property: "og:image", content: image },
		{ property: "og:image:width", content: "2400" },
		{ property: "og:image:height", content: "1260" },
		{ property: "og:image:alt", content: imageAlt },
		{ name: "twitter:card", content: "summary_large_image" },
		{ name: "twitter:title", content: title },
		{ name: "twitter:description", content: description },
		{ name: "twitter:image", content: image },
	];
}

/** The front page's preview: what a shared ytimesy.com link shows. */
/** The landing page's title in search results and link previews. */
export const SITE_TITLE =
	"ytimesy: a team of coding agents on the plan you already pay for";

/**
 * Tells search engines that "ytimesy" is a site and a brand, not a typo of
 * another name, and ties it to the GitHub organization.
 */
export const SITE_JSON_LD = JSON.stringify([
	{
		"@context": "https://schema.org",
		"@type": "WebSite",
		name: "ytimesy",
		url: `${SITE_ORIGIN}/`,
	},
	{
		"@context": "https://schema.org",
		"@type": "Organization",
		name: "ytimesy",
		url: `${SITE_ORIGIN}/`,
		logo: `${SITE_ORIGIN}/brand/favicon-192.png`,
		sameAs: ["https://github.com/y-times-y"],
	},
]);

export const SITE_PREVIEW_META = sitePreviewMeta({
	title: SITE_TITLE,
	description:
		"Our own harness for your Claude, ChatGPT or Grok plan. Use it on your Mac, in the cloud and from your phone.",
	url: `${SITE_ORIGIN}/`,
	image: "/og/home-card-team.jpg",
	imageAlt:
		"ytimesy: A team of coding agents on the plan you already pay for. Runs on your ChatGPT, Claude or Grok plan, or your API keys.",
});
