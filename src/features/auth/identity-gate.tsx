import { Auth } from "#/components/auth/auth";
import { IdentityGateCore } from "./identity-gate-core";
import { OnboardingShell } from "./onboarding-shell";

export function IdentityGate({
	children,
	initialSignedIn = false,
	signedOut,
}: {
	children: React.ReactNode;
	initialSignedIn?: boolean;
	/** Replaces the sign-in card for signed-out visitors (the landing page). */
	signedOut?: React.ReactNode;
}) {
	return (
		<IdentityGateCore
			initialSignedIn={initialSignedIn}
			pending={signedOut ?? <OnboardingShell>{null}</OnboardingShell>}
			signedOut={
				signedOut ?? (
					<OnboardingShell>
						<Auth view="signIn" />
					</OnboardingShell>
				)
			}
		>
			{children}
		</IdentityGateCore>
	);
}
