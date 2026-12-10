import { Auth } from "#/components/auth/auth";
import { BinaryRain } from "#/components/brand/binary/binary-rain";
import { OnboardingShell } from "./onboarding-shell";

/**
 * The sign-in card the web shows signed-out visitors (email and password,
 * GitHub and Google, referral code, terms). The desktop app shows this very
 * card too (desktop-welcome.tsx); only what the provider buttons do differs
 * there (components/auth/provider-button.tsx). The 1/0 rain sits behind it, as
 * it does behind /auth/$path.
 */
export function SignInScreen() {
	return (
		<OnboardingShell>
			<BinaryRain />
			<Auth view="signIn" />
		</OnboardingShell>
	);
}
