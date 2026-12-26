import { expect, it } from "vitest";
import { BLOG_POSTS, FEED_LINK } from "#/features/blog/posts";
import { blogFeed, feedXml } from "./blog-feed";

const ask = (path: string, method = "GET") =>
	blogFeed(new Request(`https://ytimesy.com${path}`, { method }));

it("serves every post, newest first, at /rss.xml", async () => {
	const response = ask("/rss.xml");
	expect(response?.status).toBe(200);
	expect(response?.headers.get("content-type")).toBe(
		"application/rss+xml; charset=utf-8",
	);
	const xml = (await response?.text()) ?? "";
	const links = [...xml.matchAll(/<item>[\s\S]*?<link>(.*?)<\/link>/g)];
	expect(links.map((match) => match[1])).toEqual(
		BLOG_POSTS.map((post) => `https://ytimesy.com${post.path}`),
	);
	expect(xml).toContain("<pubDate>Fri, 25 Dec 2026 12:00:00 GMT</pubDate>");
});

it("dates the channel from the newest post regardless of input order", () => {
	const [post] = BLOG_POSTS;
	if (!post) throw new Error("no posts");
	const xml = feedXml([
		{ ...post, path: "/blog/earlier", date: "2024-02-01" },
		{ ...post, path: "/blog/newest", date: "2025-03-14" },
		{ ...post, path: "/blog/middle", date: "2024-12-31" },
	]);
	expect(xml.match(/<lastBuildDate>.*?<\/lastBuildDate>/g)).toEqual([
		"<lastBuildDate>Fri, 14 Mar 2025 12:00:00 GMT</lastBuildDate>",
	]);
});

it("omits the build date when there are no posts", () => {
	const xml = feedXml([]);
	expect(xml).not.toContain("<lastBuildDate>");
	expect(xml).not.toContain("<item>");
	expect(xml).toContain("</channel></rss>");
});

it("escapes what a title or description may hold", () => {
	const [post] = BLOG_POSTS;
	if (!post) throw new Error("no posts");
	const xml = feedXml([{ ...post, title: `A & B <i>"it's"</i>` }]);
	expect(xml).toContain(
		"<title>A &amp; B &lt;i&gt;&quot;it&apos;s&quot;&lt;/i&gt;</title>",
	);
});

it.each([
	"/feed",
	"/feed/",
	"/rss",
	"/feed.xml",
	"/atom.xml",
	"/index.xml",
	"/blog/feed",
	"/blog/rss.xml",
])("sends the address readers try, %s, to the feed", (path) => {
	const response = ask(path);
	expect(response?.status).toBe(301);
	expect(response?.headers.get("location")).toBe("/rss.xml");
});

it("leaves every other request alone", () => {
	for (const path of ["/", "/blog", "/blog/bash-only", "/feedback", "/api/rss"])
		expect(ask(path)).toBeNull();
	expect(ask("/rss.xml", "POST")).toBeNull();
});

it("the blog's pages name the feed", () => {
	expect(FEED_LINK).toMatchObject({ rel: "alternate", href: "/rss.xml" });
});
