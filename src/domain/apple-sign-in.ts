/**
 * Sign in with Apple, in the iOS app only (packages/mobile): the system's own
 * sheet gives the app an identity token made out to its bundle id, which
 * Better Auth verifies at `/api/auth/sign-in/social`. The one-time
 * authorization code travels with it, so the server can get the token that
 * ends the app's access at Apple when the account is deleted.
 */

/** Who Apple's tokens are made out to: `ios.bundleIdentifier` in packages/mobile/app.json. */
export const APPLE_APP_BUNDLE_ID = "com.ytimesy.app";

/** Better Auth's route for a provider's identity token. */
export const SOCIAL_SIGN_IN = "/api/auth/sign-in/social";

export type AppleCredential = {
	readonly identityToken: string;
	readonly authorizationCode: string | null;
	/** Apple gives the name only the first time. */
	readonly firstName?: string | null;
	readonly lastName?: string | null;
};

/** The body of the phone's sign-in request. */
export function appleSignInBody(credential: AppleCredential, nonce: string) {
	const { identityToken, authorizationCode, firstName, lastName } = credential;
	return {
		provider: "apple" as const,
		idToken: {
			token: identityToken,
			nonce,
			...(firstName || lastName
				? {
						user: {
							name: {
								...(firstName ? { firstName } : {}),
								...(lastName ? { lastName } : {}),
							},
						},
					}
				: {}),
		},
		...(authorizationCode ? { additionalData: { authorizationCode } } : {}),
	};
}

/** The authorization code in a sign-in request's body, or null. */
export function appleAuthorizationCode(body: unknown): string | null {
	const sent = body as
		| { provider?: unknown; additionalData?: { authorizationCode?: unknown } }
		| undefined;
	const code = sent?.additionalData?.authorizationCode;
	return sent?.provider === "apple" &&
		typeof code === "string" &&
		code.length > 0 &&
		code.length <= 2048
		? code
		: null;
}
