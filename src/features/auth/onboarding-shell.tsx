import type { ReactNode } from "react";
import { BrandLink } from "#/components/brand/brand-link";
import { Wordmark } from "#/components/brand/wordmark";

export function YtimesyBrand() {
	return (
		<BrandLink>
			<Wordmark />
		</BrandLink>
	);
}

export function OnboardingShell({
	children,
	beside,
}: {
	children: ReactNode;
	/** The app beside the form on a wide screen (sign-in-stage.tsx). */
	beside?: ReactNode;
}) {
	if (!beside) return <main className="onboarding-shell">{children}</main>;
	return (
		<main className="onboarding-shell" data-beside="true">
			<div className="onboarding-form">{children}</div>
			{beside}
		</main>
	);
}
