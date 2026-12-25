/**
 * Signing in to the desktop app with GitHub or Google (packages/desktop):
 * the provider's pages run in the user's own browser, where their passkeys,
 * password manager and existing provider session are, and where Google
 * allows them (it refuses embedded app windows). The app gets the session
 * through a loopback redirect (RFC 8252), bound to a secret only it holds:
 *
 * 1. The app makes a verifier, keeps it, and opens the browser at
 *    `DESKTOP_SIGN_IN_START` with its SHA-256 (the challenge) and the port of
 *    a server it listens with on 127.0.0.1.
 * 2. The browser signs in as on the web; `DESKTOP_SIGN_IN_FINISH` then makes a
 *    one-time code for that account and the challenge, and sends the browser
 *    to `http://127.0.0.1:<port>/ytimesy-sign-in?code=…`.
 * 3. The app spends the code with its verifier at `DESKTOP_SIGN_IN_EXCHANGE`
 *    from its own window, which gets a session of its own.
 *
 * A code is useless without the verifier, and the exchange answers only a
 * request with the app's header (no page can send one cross-site), so a link
 * can neither sign the app into someone else's account nor a browser into it.
 *
 * The phone app (packages/mobile) signs in the same way with one difference:
 * its system sign-in sheet hands the answer back through the app's own scheme
 * (`ytimesy://sign-in?code=…`) instead of a listener on 127.0.0.1. Another app
 * that registers the scheme can see the code but not the verifier, so it
 * cannot spend it. The phone may also start with email: the web's own sign-in
 * page, which then comes back through `APP_SIGN_IN_RETURN`.
 */

export const DESKTOP_SIGN_IN_PROVIDERS = ["github", "google"] as const;
export type DesktopSignInProvider = (typeof DESKTOP_SIGN_IN_PROVIDERS)[number];

/** The phone app's own scheme takes the code when no port is asked for. */
export const APP_SIGN_IN_CALLBACK = "ytimesy://sign-in";
/** The start link's `handBack` for the phone app. */
export const APP_HAND_BACK = "app";
/** The page the web's email sign-in returns to, on its way back to the phone app. */
export const APP_SIGN_IN_RETURN = "/app-sign-in";
/** The phone app asks for the exchange's answer as JSON: it cannot read a redirect's cookie. */
export const APP_EXCHANGE_HEADER = "x-ytimesy-app";

/** Where a finished sign-in hands its code: a port on 127.0.0.1, or the phone app. */
export type SignInHandBack = number | typeof APP_HAND_BACK;

/** Opened in the user's browser by the app. */
export const DESKTOP_SIGN_IN_START = "/api/desktop/sign-in";
/** Better Auth's own routes (the desktop-sign-in plugin), under /api/auth. */
export const DESKTOP_SIGN_IN_FINISH = "/api/auth/desktop/finish";
export const DESKTOP_SIGN_IN_EXCHANGE = "/api/auth/desktop/exchange";
/** Where the browser hands the code to the app, on 127.0.0.1. */
export const DESKTOP_SIGN_IN_CALLBACK_PATH = "/ytimesy-sign-in";

/** The exchange's headers: only the app's window sends them. */
export const DESKTOP_EXCHANGE_HEADER = {
	code: "x-ytimesy-desktop-code",
	verifier: "x-ytimesy-desktop-verifier",
} as const;

/** A code or verifier lives this long. */
export const DESKTOP_SIGN_IN_CODE_TTL_MS = 2 * 60_000;
/** The browser has this long to finish signing in. */
export const DESKTOP_SIGN_IN_WINDOW_MS = 10 * 60_000;

const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;

/** 32 random bytes, base64url: the verifier, a challenge and a code all look like this. */
export function isDesktopSignInToken(value: unknown): value is string {
	return typeof value === "string" && BASE64URL_32_BYTES.test(value);
}

export function isDesktopSignInProvider(
	value: unknown,
): value is DesktopSignInProvider {
	return (
		typeof value === "string" &&
		(DESKTOP_SIGN_IN_PROVIDERS as readonly string[]).includes(value)
	);
}

/** An unprivileged port on 127.0.0.1 (what the app listens with). */
export function loopbackPort(value: unknown): number | null {
	const port = typeof value === "string" ? Number(value) : value;
	return typeof port === "number" &&
		Number.isInteger(port) &&
		port >= 1024 &&
		port <= 65_535
		? port
		: null;
}

export function loopbackCallbackUrl(
	port: number,
	answer: { readonly code: string } | { readonly error: string },
) {
	const url = new URL(
		`http://127.0.0.1:${port}${DESKTOP_SIGN_IN_CALLBACK_PATH}`,
	);
	if ("code" in answer) url.searchParams.set("code", answer.code);
	else url.searchParams.set("error", answer.error.slice(0, 64));
	return url.toString();
}

/** The address that gives the app its code (or why there is none). */
export function handBackUrl(
	to: SignInHandBack,
	answer: { readonly code: string } | { readonly error: string },
) {
	if (to !== APP_HAND_BACK) return loopbackCallbackUrl(to, answer);
	const query = new URLSearchParams(
		"code" in answer
			? { code: answer.code }
			: { error: answer.error.slice(0, 64) },
	);
	return `${APP_SIGN_IN_CALLBACK}?${query}`;
}

function base64url(bytes: Uint8Array) {
	let text = "";
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomDesktopSignInToken() {
	return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The challenge of a verifier: base64url(SHA-256(verifier)), as in PKCE. */
export async function desktopSignInChallenge(verifier: string) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	return base64url(new Uint8Array(digest));
}
