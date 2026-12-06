/**
 * The id of an empty element right after the front page's hero (the header's
 * neighbour, the headline and the app preview). The page's first paint waits
 * until it is parsed (a render-blocking expect link): the preview is about
 * 100 KB of markup, and a browser that paints between two chunks of it shows
 * the header's buttons and the chat's messages at one size, then the next
 * chunk and the webfont move them (a layout shift of 0.01 to 0.1, only on a
 * slow or busy load). Browsers without render-blocking expect links ignore it.
 */
export const LANDING_HERO_END = "landing-hero-end";

/** The head links that make that wait: the signed-out web front page only. */
export function landingHeadLinks(page: {
	readonly signedIn: boolean;
	readonly desktop: boolean;
}) {
	if (page.signedIn || page.desktop) return [];
	return [
		{
			rel: "expect",
			href: `#${LANDING_HERO_END}`,
			blocking: "render",
		},
	];
}
