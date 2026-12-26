import { describe, expect, it } from "vitest";
import { acceptingPage } from "./page-accept";

const ask = (path: string, accept?: string, method = "GET") =>
	new Request(`https://ytimesy.com${path}`, {
		method,
		headers: { "x-kept": "1", ...(accept ? { accept } : {}) },
	});

describe("acceptingPage", () => {
	it.each([
		"application/rss+xml",
		"application/atom+xml, application/rss+xml;q=0.9",
		"application/activity+json",
		"image/png",
		"application/json",
	])(
		"a reader that asks for %s gets the page, not a server error",
		(accept) => {
			const page = acceptingPage(ask("/blog/bash-only", accept));
			expect(page.headers.get("accept")).toBe(`${accept}, text/html;q=0.1`);
			expect(page.headers.get("x-kept")).toBe("1");
			expect(page.url).toBe("https://ytimesy.com/blog/bash-only");
		},
	);

	it("keeps the visitor's region, which Cloudflare puts on the request", () => {
		const request = Object.assign(ask("/", "application/rss+xml"), {
			cf: { country: "DE" },
		});
		expect((acceptingPage(request) as { cf?: unknown }).cf).toEqual({
			country: "DE",
		});
	});

	it("leaves every other request as it is", () => {
		for (const request of [
			ask("/"),
			ask("/", "text/html,application/xhtml+xml"),
			ask("/", "image/png, */*;q=0.8"),
			ask("/api/version", "application/json"),
			ask("/_serverFn/abc", "application/json"),
			ask("/", "application/json", "POST"),
		])
			expect(acceptingPage(request)).toBe(request);
	});
});
