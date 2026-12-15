import { expect, it } from "vitest";
import { shortLink } from "./link-failure-toast";

// The toast itself (Copy, Open, shown on a refused hand-off) is proven in the
// app: packages/desktop/e2e/journeys/links-open-in-browser.e2e.ts.

it("shows a link as host and path on one line", () => {
	expect(shortLink("https://example.com/docs/page?x=1&y=2#top")).toBe(
		"example.com/docs/page",
	);
	expect(shortLink("https://example.com/")).toBe("example.com");
	expect(shortLink("mailto:hi@example.com")).toBe("hi@example.com");
	expect(shortLink("not a url")).toBe("not a url");
	expect(shortLink(`https://example.com/${"a".repeat(100)}`).length).toBe(60);
});
