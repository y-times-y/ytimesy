import { use } from "react";

type SignInScreenModule = typeof import("./sign-in-screen");

let screen: Promise<SignInScreenModule> | null = null;

/**
 * The sign-in card's code (the form, GitHub and Google buttons) is not part
 * of the workspace page's first load: signed-in users never need it. The
 * desktop's signed-out page loads it before it renders on the server (the
 * route's loader) and before React hydrates it (hydration-ready.ts), and
 * marks the promise settled so `use` reads it without suspending: the card is
 * in the first paint, and hydration finds the same markup.
 */
export function loadSignInScreen() {
	if (!screen) {
		const loading = import("./sign-in-screen");
		screen = loading;
		void loading.then((module) =>
			Object.assign(loading, { status: "fulfilled", value: module }),
		);
	}
	return screen;
}

/**
 * What the desktop app shows signed out, in place of the website's front
 * page: the same sign-in card as the web (sign-in-screen.tsx). GitHub and
 * Google open the person's own browser and send them back
 * (desktop-social-sign-in.ts); email and password stay in the window.
 */
export function DesktopWelcome() {
	const { SignInScreen } = use(loadSignInScreen());
	return <SignInScreen />;
}
