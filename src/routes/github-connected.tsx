import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { Button } from "#/components/ui/button";
import {
	APP_INSTALLED_LINK,
	DESKTOP_INSTALLED_LINK,
} from "#/domain/github-install";
import { OnboardingShell } from "#/features/auth/onboarding-shell";

/**
 * Shown after installing the GitHub app in a browser that is not the app: the
 * Mac or phone app opened it, or nobody is signed in here.
 */
export const Route = createFileRoute("/github-connected")({
	validateSearch: (search: Record<string, unknown>): { from?: "desktop" } =>
		search.from === "desktop" ? { from: "desktop" } : {},
	head: () => ({
		meta: [
			{ title: "GitHub is connected · ytimesy" },
			{ name: "robots", content: "noindex" },
		],
	}),
	component: GithubConnected,
});

const openApp = () => {
	window.location.href = /Android|iPhone|iPad/.test(navigator.userAgent)
		? APP_INSTALLED_LINK
		: DESKTOP_INSTALLED_LINK;
};

function GithubConnected() {
	const { from } = Route.useSearch();
	useEffect(() => {
		if (from === "desktop") openApp();
	}, [from]);
	return (
		<OnboardingShell>
			<div className="auth-page">
				<h1 className="text-xl font-semibold">GitHub is connected</h1>
				<p className="auth-page-status">Go back to ytimesy to carry on.</p>
				<Button type="button" size="lg" onClick={openApp}>
					Open ytimesy
				</Button>
				<a className="auth-page-link" href="/auth/sign-in">
					Use it in this browser
				</a>
			</div>
		</OnboardingShell>
	);
}
