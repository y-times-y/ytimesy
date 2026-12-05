import { type AuthView, getProviderId } from "@better-auth-ui/core";
import { useAuth } from "@better-auth-ui/react";
import { useMemo } from "react";

import { useDesktopSignInState } from "#/features/auth/desktop-social-sign-in";
import { cn } from "#/lib/utils.ts";
import { ProviderButton } from "./provider-button";

type ProviderButtonsProps = {
	socialLayout?: SocialLayout;
	view?: AuthView;
};

export type SocialLayout = "auto" | "horizontal" | "vertical" | "grid";

/**
 * Render sign-in buttons for configured social providers. Each button owns its own sign-in mutation
 * and reads the shared sign-in pending state from React Query.
 *
 * @param socialLayout - Preferred layout for the provider buttons; `"auto"` chooses based on the number of providers.
 */
export function ProviderButtons({
	socialLayout = "auto",
	view = "signIn",
}: ProviderButtonsProps) {
	const { socialProviders } = useAuth();
	const { failed } = useDesktopSignInState();

	const resolvedSocialLayout = useMemo(() => {
		if (socialLayout === "auto") {
			if (socialProviders?.length && socialProviders.length >= 4) {
				return "horizontal";
			}

			return "vertical";
		}

		return socialLayout;
	}, [socialLayout, socialProviders?.length]);

	return (
		<div
			className={cn(
				"gap-3",
				resolvedSocialLayout === "grid" && "grid grid-cols-2",
				resolvedSocialLayout === "vertical" && "flex flex-col",
				resolvedSocialLayout === "horizontal" && "flex flex-row flex-wrap",
			)}
		>
			{socialProviders?.map((provider) => (
				<ProviderButton
					key={getProviderId(provider)}
					provider={provider}
					view={view}
					display={
						resolvedSocialLayout === "vertical"
							? "full"
							: resolvedSocialLayout === "grid"
								? "name"
								: "icon"
					}
					className={cn(resolvedSocialLayout === "horizontal" && "flex-1")}
				/>
			))}
			{failed ? (
				<p
					role="alert"
					className="w-full basis-full text-center text-sm text-destructive"
				>
					Couldn't open your browser. Try again, or use email.
				</p>
			) : null}
		</div>
	);
}
