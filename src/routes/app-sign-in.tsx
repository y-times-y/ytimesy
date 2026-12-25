import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { DESKTOP_SIGN_IN_FINISH } from "#/domain/desktop-sign-in";

/**
 * Where the web's email sign-in returns to when the phone app started it
 * (src/domain/desktop-sign-in.ts): on to the step that hands the app its
 * code. A page, not a redirect route, because the sign-in form gets here by
 * client navigation.
 */
export const Route = createFileRoute("/app-sign-in")({ component: AppSignIn });

function AppSignIn() {
	useEffect(() => window.location.replace(DESKTOP_SIGN_IN_FINISH), []);
	return (
		<main className="auth-page">
			<p className="auth-page-status" role="status">
				Going back to the app…
			</p>
		</main>
	);
}
