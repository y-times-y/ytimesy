import { expect, it } from "vitest";
import { LANDING_HERO_END, landingHeadLinks } from "./landing-first-paint";

it("the signed-out front page's first paint waits for the whole top of the page", () => {
	expect(landingHeadLinks({ signedIn: false, desktop: false })).toContainEqual({
		rel: "expect",
		href: `#${LANDING_HERO_END}`,
		blocking: "render",
	});
});

it("no other page waits for the landing marker", () => {
	for (const page of [
		{ signedIn: true, desktop: false },
		{ signedIn: false, desktop: true },
	])
		expect(landingHeadLinks(page)).toEqual([]);
});
