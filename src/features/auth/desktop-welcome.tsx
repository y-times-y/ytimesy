import { useState } from "react";
import { Wordmark } from "#/components/brand/wordmark";
import { Button } from "#/components/ui/button";
import type { DesktopBridge } from "#/domain/desktop-bridge";
import type { DesktopSignInProvider } from "#/domain/desktop-sign-in";
import { OnboardingShell } from "./onboarding-shell";

const PROVIDERS: readonly { id: DesktopSignInProvider; label: string }[] = [
	{ id: "github", label: "Continue with GitHub" },
	{ id: "google", label: "Continue with Google" },
];

/**
 * What the desktop app shows signed out, in place of the website's front
 * page: the browser does the sign-in (passkeys, password manager), then
 * sends the person back here.
 */
export function DesktopWelcome() {
	const [starting, setStarting] = useState<DesktopSignInProvider | null>(null);
	const bridge: DesktopBridge | undefined =
		typeof window === "undefined"
			? undefined
			: (window as { ytimesyDesktop?: DesktopBridge }).ytimesyDesktop;
	const start = (provider: DesktopSignInProvider) => {
		setStarting(provider);
		// An older app has no bridge call: the web sign-in page still works.
		if (bridge?.signIn)
			void bridge.signIn(provider).catch(() => setStarting(null));
		else window.location.assign("/auth/sign-in");
	};
	return (
		<OnboardingShell>
			<div className="desktop-welcome">
				<Wordmark size={34} />
				<h1>Sign in to ytimesy</h1>
				<div className="desktop-welcome-actions">
					{PROVIDERS.map(({ id, label }) => (
						<Button
							key={id}
							size="lg"
							variant={id === "github" ? "default" : "outline"}
							disabled={starting !== null}
							onClick={() => start(id)}
						>
							{starting === id ? "Opening your browser" : label}
						</Button>
					))}
				</div>
				<a className="desktop-welcome-email" href="/auth/sign-in">
					Use email instead
				</a>
			</div>
		</OnboardingShell>
	);
}
