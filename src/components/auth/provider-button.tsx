"use client";

import {
	type AuthSocialProvider,
	type AuthView,
	authMutationKeys,
	getProviderId,
	getProviderName,
	type OAuthPopupAuthClient,
} from "@better-auth-ui/core";
import {
	renderProviderIcon,
	useAuth,
	useFetchOptions,
	useSignInOAuthPopup,
	useSignInSocial,
} from "@better-auth-ui/react";
import { useIsMutating } from "@tanstack/react-query";
import type { ComponentProps } from "react";

import { Button } from "#/components/ui/button.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import { isDesktopSignInProvider } from "#/domain/desktop-sign-in";
import { safeReturnTo, withReturnTo } from "#/domain/return-to";
import {
	startDesktopSocialSignIn,
	useDesktopSignInState,
} from "#/features/auth/desktop-social-sign-in";
import { cn } from "#/lib/utils.ts";
import { LastUsedBadge } from "./last-login-method/last-used-badge";

type ProviderButtonProps = {
	provider: AuthSocialProvider;
	display?: "full" | "name" | "icon";
	view?: AuthView;
} & Omit<ComponentProps<typeof Button>, "onClick" | "children" | "disabled">;

/**
 * Social provider sign-in button.
 *
 * @param provider - Provider to sign in with.
 * @param display - `"full"` (e.g. "Continue with Google"), `"name"` (just the provider name), or `"icon"` (icon only).
 */
export function ProviderButton({
	provider,
	display = "full",
	view = "signIn",
	variant = "outline",
	className,
	...props
}: ProviderButtonProps) {
	const {
		authClient,
		baseURL,
		localization,
		navigate,
		redirectTo,
		socialSignInMode,
	} = useAuth();

	const returnTo = safeReturnTo(redirectTo);
	const callbackURL = `${baseURL}${returnTo}`;
	// A failed or cancelled provider sign-in comes back to sign-in still holding the return path.
	const errorCallbackURL = `${baseURL}${withReturnTo("/auth/sign-in", returnTo)}`;
	const { fetchOptions, resetFetchOptions } = useFetchOptions();

	const { mutate: signInSocial, isPending: signInSocialPending } =
		useSignInSocial(authClient, { onError: resetFetchOptions });
	const { mutate: signInPopup, isPending: signInPopupPending } =
		useSignInOAuthPopup(authClient as OAuthPopupAuthClient, {
			onError: resetFetchOptions,
		});

	const providerId = getProviderId(provider);
	const providerIcon = renderProviderIcon(provider);

	const signInMutating = useIsMutating({
		mutationKey: authMutationKeys.signIn.all,
	});
	const signUpMutating = useIsMutating({
		mutationKey: authMutationKeys.signUp.all,
	});
	// In the desktop app the person's own browser signs in (the bridge call).
	const desktopSignIn = useDesktopSignInState();
	const startingInBrowser = desktopSignIn.starting === providerId;
	const isPending =
		signInMutating + signUpMutating > 0 || desktopSignIn.starting !== null;

	const handleSignIn = () => {
		if (
			isDesktopSignInProvider(providerId) &&
			startDesktopSocialSignIn(providerId)
		)
			return;
		if (socialSignInMode === "popup") {
			signInPopup(
				{
					provider: providerId,
					callbackURL,
					requestSignUp: view === "signUp",
				},
				{ onSuccess: () => navigate({ to: returnTo }) },
			);
			return;
		}

		signInSocial({
			provider: providerId,
			callbackURL,
			errorCallbackURL,
			fetchOptions,
		});
	};

	return (
		<Button
			type="button"
			variant={variant}
			disabled={isPending}
			onClick={handleSignIn}
			className={cn("relative overflow-visible", className)}
			{...props}
		>
			{signInSocialPending || signInPopupPending || startingInBrowser ? (
				<Spinner />
			) : (
				providerIcon
			)}

			{startingInBrowser
				? "Opening your browser"
				: display === "full"
					? localization.auth.continueWith.replace(
							"{{provider}}",
							getProviderName(provider),
						)
					: display === "name"
						? getProviderName(provider)
						: null}

			{display === "icon" && (
				<span className="sr-only">{getProviderName(provider)}</span>
			)}

			{view !== "signUp" && <LastUsedBadge method={providerId} floating />}
		</Button>
	);
}
