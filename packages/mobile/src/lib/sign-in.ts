import * as Apple from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { appleSignInBody, SOCIAL_SIGN_IN } from "#/domain/apple-sign-in";
import {
	APP_EXCHANGE_HEADER,
	APP_HAND_BACK,
	APP_SIGN_IN_CALLBACK,
	DESKTOP_EXCHANGE_HEADER,
	DESKTOP_SIGN_IN_EXCHANGE,
	DESKTOP_SIGN_IN_START,
	type DesktopSignInProvider,
} from "#/domain/desktop-sign-in";
import { BASE_URL } from "./config";
import { appleRefusal, sessionCookieFrom } from "./wire";

const SESSION_KEY = "ytimesy.session";

export const loadSession = () => SecureStore.getItem(SESSION_KEY);

export async function storeSession(session: string | null) {
	if (session === null) await SecureStore.deleteItemAsync(SESSION_KEY);
	else
		await SecureStore.setItemAsync(SESSION_KEY, session, {
			keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
		});
}

const base64url = (text: string) =>
	text.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function randomToken() {
	const bytes = Crypto.getRandomBytes(32);
	return base64url(btoa(String.fromCharCode(...bytes)));
}

/**
 * Signs in through the system's sign-in sheet (src/domain/desktop-sign-in.ts):
 * the web's own sign-in runs there, and its one-time code comes back through
 * the app's scheme. Only this app holds the verifier that spends the code.
 * Null when the person closed the sheet.
 */
export async function signIn(
	provider: DesktopSignInProvider | "email",
): Promise<string | null> {
	const verifier = randomToken();
	const challenge = base64url(
		await Crypto.digestStringAsync(
			Crypto.CryptoDigestAlgorithm.SHA256,
			verifier,
			{ encoding: Crypto.CryptoEncoding.BASE64 },
		),
	);
	const start = new URLSearchParams({
		provider,
		challenge,
		handBack: APP_HAND_BACK,
	});
	const result = await WebBrowser.openAuthSessionAsync(
		`${BASE_URL}${DESKTOP_SIGN_IN_START}?${start}`,
		APP_SIGN_IN_CALLBACK,
	);
	if (result.type !== "success") return null;
	const code = /[?&]code=([A-Za-z0-9_-]{43})(?:&|#|$)/.exec(result.url)?.[1];
	if (!code) throw new Error("Sign-in did not finish. Try again.");
	const response = await fetch(`${BASE_URL}${DESKTOP_SIGN_IN_EXCHANGE}`, {
		credentials: "omit",
		headers: {
			Origin: BASE_URL,
			[DESKTOP_EXCHANGE_HEADER.code]: code,
			[DESKTOP_EXCHANGE_HEADER.verifier]: verifier,
			[APP_EXCHANGE_HEADER]: "1",
		},
	});
	const session = sessionCookieFrom(response.headers.get("set-cookie"));
	if (!response.ok || !session)
		throw new Error("Sign-in did not finish. Try again.");
	return session;
}

/**
 * Signs in with the system's own Apple sheet (iOS). The nonce ties Apple's
 * token to this request. Null when the person closed the sheet.
 */
export async function signInWithApple(): Promise<string | null> {
	const nonce = randomToken();
	const credential = await Apple.signInAsync({
		requestedScopes: [
			Apple.AppleAuthenticationScope.FULL_NAME,
			Apple.AppleAuthenticationScope.EMAIL,
		],
		nonce,
	}).catch((cause: { code?: string }) => {
		if (cause?.code === "ERR_REQUEST_CANCELED") return null;
		throw new Error("Apple sign-in did not finish. Try again.");
	});
	if (!credential) return null;
	const { identityToken, authorizationCode, fullName } = credential;
	if (!identityToken)
		throw new Error("Apple sign-in did not finish. Try again.");
	const response = await fetch(`${BASE_URL}${SOCIAL_SIGN_IN}`, {
		method: "POST",
		credentials: "omit",
		headers: { "Content-Type": "application/json", Origin: BASE_URL },
		body: JSON.stringify(
			appleSignInBody(
				{
					identityToken,
					authorizationCode,
					firstName: fullName?.givenName,
					lastName: fullName?.familyName,
				},
				nonce,
			),
		),
	});
	const session = sessionCookieFrom(response.headers.get("set-cookie"));
	if (!response.ok || !session)
		throw new Error(appleRefusal(await response.text()));
	return session;
}
