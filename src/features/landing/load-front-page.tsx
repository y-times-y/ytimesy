import { use } from "react";
// The styles stay with the route: they are in the page's head from the first
// byte, so the server's HTML never shows without them.
import "./landing-page.css";
import "./preview/preview-styles.gen";
import "./worlds/reasons.css";

type FrontPageModule = typeof import("./front-page");

let page: Promise<FrontPageModule> | null = null;

/**
 * The front page's code (a whole preview of the app in it) is not part of the
 * workspace's first load: signed-in people never see it. As with the sign-in
 * card (desktop-welcome.tsx), the route's loader has it before the page
 * renders and hydration-ready.ts before React hydrates it.
 */
export function loadFrontPage() {
	if (!page) {
		const loading = import("./front-page");
		page = loading;
		void loading.then(
			(module) =>
				Object.assign(loading, { status: "fulfilled", value: module }),
			// A failed download is asked for again next time.
			() => {
				page = null;
			},
		);
	}
	return page;
}

export function FrontPage() {
	const { LandingPage } = use(loadFrontPage());
	return <LandingPage />;
}
