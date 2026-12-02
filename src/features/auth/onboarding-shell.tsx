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

export function OnboardingShell({ children }: { children: ReactNode }) {
	return <main className="onboarding-shell">{children}</main>;
}
