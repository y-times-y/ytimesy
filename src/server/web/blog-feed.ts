import {
	BLOG_POSTS,
	type BlogPost,
	FEED_PATH,
	SITE_ORIGIN,
} from "#/features/blog/posts";

/** The addresses feed readers try on a site that names no feed. */
const ALIASES =
	/^\/(?:blog\/)?(?:feed|rss|feed\.xml|rss\.xml|atom\.xml|index\.xml)\/?$/;

const ESCAPES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&apos;",
};
const escapeXml = (text: string) =>
	text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);

// Noon UTC: the post’s own date in every time zone people read it in.
const rssDate = (date: string) => new Date(`${date}T12:00:00Z`).toUTCString();

/** The blog as RSS 2.0: each post's title, summary and link. */
export function feedXml(posts: readonly BlogPost[]) {
	const newestDate = posts.reduce(
		(newest, post) => (post.date > newest ? post.date : newest),
		"",
	);
	const lastBuildDate = newestDate
		? `<lastBuildDate>${rssDate(newestDate)}</lastBuildDate>`
		: "";
	const items = posts.map((post) => {
		const url = escapeXml(`${SITE_ORIGIN}${post.path}`);
		const date = rssDate(post.date);
		return `<item><title>${escapeXml(post.title)}</title><link>${url}</link><guid>${url}</guid><pubDate>${date}</pubDate><description>${escapeXml(post.description)}</description></item>`;
	});
	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>ytimesy blog</title><link>${SITE_ORIGIN}/blog</link><description>Notes from the team building ytimesy, the AI software engineer in the cloud.</description><language>en</language><atom:link href="${SITE_ORIGIN}${FEED_PATH}" rel="self" type="application/rss+xml"/>
${lastBuildDate}
${items.join("\n")}
</channel></rss>
`;
}

/** The blog's feed, or a redirect to it; null when the request is for something else. */
export function blogFeed(request: Request): Response | null {
	if (request.method !== "GET" && request.method !== "HEAD") return null;
	const { pathname } = new URL(request.url);
	if (!ALIASES.test(pathname)) return null;
	if (pathname !== FEED_PATH)
		return new Response(null, {
			status: 301,
			headers: { location: FEED_PATH },
		});
	return new Response(feedXml(BLOG_POSTS), {
		headers: {
			"content-type": "application/rss+xml; charset=utf-8",
			"cache-control": "public, max-age=600",
		},
	});
}
