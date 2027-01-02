import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { setTokenUtil } from "better-auth/oauth2";
import {
	APPLE_APP_BUNDLE_ID,
	appleAuthorizationCode,
} from "#/domain/apple-sign-in";

/**
 * The server's side of Sign in with Apple (src/domain/apple-sign-in.ts).
 * Better Auth verifies the identity token; this trades the authorization code
 * for Apple's refresh token, kept encrypted on the account's row, and spends
 * that token to end the app's access when the account is deleted.
 */

const APPLE = "https://appleid.apple.com";
const TIMEOUT_MS = 8_000;
const CLIENT_SECRET_TTL_S = 5 * 60;

export type AppleSettings = {
	readonly teamId: string;
	readonly keyId: string;
	/** The .p8 file's text; `\n` may be written out. */
	readonly privateKey: string;
};

/** Null while the Apple key is not set: the provider is then not offered. */
export function appleSettings(config: {
	APPLE_TEAM_ID?: string;
	APPLE_SIGN_IN_KEY_ID?: string;
	APPLE_SIGN_IN_PRIVATE_KEY?: string;
}): AppleSettings | null {
	const {
		APPLE_TEAM_ID: teamId,
		APPLE_SIGN_IN_KEY_ID: keyId,
		APPLE_SIGN_IN_PRIVATE_KEY: privateKey,
	} = config;
	return teamId && keyId && privateKey ? { teamId, keyId, privateKey } : null;
}

/** A key of ours that Apple made: the sign-in one, or the push one. */
export type AppleKey = Pick<AppleSettings, "teamId" | "keyId" | "privateKey">;

const base64url = (value: string | ArrayBuffer) =>
	(typeof value === "string"
		? Buffer.from(value)
		: Buffer.from(new Uint8Array(value))
	).toString("base64url");

/** An ES256 token signed with one of our keys, which is how Apple knows us. */
export async function appleToken(
	{ teamId, keyId, privateKey }: AppleKey,
	claims: Readonly<Record<string, unknown>>,
	now = Date.now(),
) {
	const der = Buffer.from(
		privateKey.replace(/\\n/g, "\n").replace(/-----[^-]+-----|\s/g, ""),
		"base64",
	);
	const algorithm = { name: "ECDSA", namedCurve: "P-256" };
	const key = await crypto.subtle.importKey("pkcs8", der, algorithm, false, [
		"sign",
	]);
	const unsigned = `${base64url(
		JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }),
	)}.${base64url(
		JSON.stringify({
			iss: teamId,
			iat: Math.floor(now / 1000),
			...claims,
		}),
	)}`;
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		key,
		new TextEncoder().encode(unsigned),
	);
	return `${unsigned}.${base64url(signature)}`;
}

/** What Apple takes as the client's secret: short-lived. */
export const appleClientSecret = (settings: AppleSettings, now = Date.now()) =>
	appleToken(
		settings,
		{
			exp: Math.floor(now / 1000) + CLIENT_SECRET_TTL_S,
			aud: APPLE,
			sub: APPLE_APP_BUNDLE_ID,
		},
		now,
	);

async function askApple(
	path: "/auth/token" | "/auth/revoke",
	settings: AppleSettings,
	fields: Record<string, string>,
) {
	const response = await fetch(`${APPLE}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: APPLE_APP_BUNDLE_ID,
			client_secret: await appleClientSecret(settings),
			...fields,
		}).toString(),
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`Apple answered ${response.status}.`);
	return response;
}

/** The refresh token a one-time authorization code is worth. */
export async function appleRefreshToken(settings: AppleSettings, code: string) {
	const response = await askApple("/auth/token", settings, {
		grant_type: "authorization_code",
		code,
	});
	const { refresh_token: token } = (await response.json()) as {
		refresh_token?: unknown;
	};
	if (typeof token !== "string" || !token)
		throw new Error("Apple gave no refresh token.");
	return token;
}

/** Ends the app's access to this Apple account, as deleting the account must. */
export async function revokeAppleAccess(
	settings: AppleSettings,
	refreshToken: string,
) {
	await askApple("/auth/revoke", settings, {
		token: refreshToken,
		token_type_hint: "refresh_token",
	});
}

/**
 * Better Auth plugin: after an Apple sign-in, keeps the refresh token on the
 * account. A failure is logged and the person is still signed in; the next
 * sign-in brings a new code.
 */
export function appleSignIn(settings: AppleSettings): BetterAuthPlugin {
	return {
		id: "ytimesy-apple-sign-in",
		hooks: {
			after: [
				{
					matcher: (context) => context.path === "/sign-in/social",
					handler: createAuthMiddleware(async (c) => {
						const userId = c.context.newSession?.user.id;
						const code = appleAuthorizationCode(c.body);
						if (!userId || !code) return;
						try {
							const token = await appleRefreshToken(settings, code);
							const { internalAdapter } = c.context;
							const account = (await internalAdapter.findAccounts(userId)).find(
								({ providerId }) => providerId === "apple",
							);
							if (account)
								await internalAdapter.updateAccount(account.id, {
									refreshToken: await setTokenUtil(token, c.context),
								});
						} catch (error) {
							console.error("Could not keep Apple's refresh token.", {
								userId,
								error: error instanceof Error ? error.message : String(error),
							});
						}
					}),
				},
			],
		},
	} satisfies BetterAuthPlugin;
}
