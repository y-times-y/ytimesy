import { Auth } from "#/components/auth/auth";
import { OnboardingShell } from "./onboarding-shell";

/**
 * The sign-in card the web shows signed-out visitors (email and password,
 * GitHub and Google, referral code, terms). The desktop app shows this very
 * card too (desktop-welcome.tsx); only what the provider buttons do differs
 * there (components/auth/provider-button.tsx).
 */
export function SignInScreen() {
	return (
		<OnboardingShell>
			<Auth view="signIn" />
		</OnboardingShell>
	);
}
