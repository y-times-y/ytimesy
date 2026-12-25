import type { BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	getSessionFromCtx,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as z from "zod";
import {
	APP_EXCHANGE_HEADER,
	APP_HAND_BACK,
	APP_SIGN_IN_RETURN,
	DESKTOP_EXCHANGE_HEADER,
	DESKTOP_SIGN_IN_CODE_TTL_MS,
	DESKTOP_SIGN_IN_FINISH,
	DESKTOP_SIGN_IN_WINDOW_MS,
	type DesktopSignInProvider,
	desktopSignInChallenge,
	handBackUrl,
	isDesktopSignInProvider,
	isDesktopSignInToken,
	loopbackPort,
	randomDesktopSignInToken,
	type SignInHandBack,
} from "#/domain/desktop-sign-in";
import { RETURN_TO_PARAM, safeReturnTo } from "#/domain/return-to";

/**
 * The server's side of signing in to the desktop app in the user's browser
 * (src/domain/desktop-sign-in.ts has the whole flow and why it is safe).
 */

/** The browser's sign-in in progress: the app's challenge and where its code goes. */
const PENDING_COOKIE = "ytimesy_desktop_sign_in";
const VERIFICATION_PREFIX = "desktop-sign-in:";

type Pending = {
	readonly challenge: string;
	/** The app's port on 127.0.0.1, or "app" for the phone app's scheme. */
	readonly port: SignInHandBack;
	readonly returnTo: string;
};

const handBack = (value: unknown): SignInHandBack | null =>
	value === APP_HAND_BACK ? APP_HAND_BACK : loopbackPort(value);

const encoder = new TextEncoder();

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
	Buffer.from(
		bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
	).toString("base64url");

const hmacKey = (secret: string, usage: "sign" | "verify") =>
	crypto.subtle.importKey(
		"raw",
		encoder.encode(`ytimesy-desktop-sign-in-pending.v1:${secret}`),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[usage],
	);

/**
 * The cookie's value: the pending sign-in and its expiry, signed with the
 * auth secret (HMAC-SHA-256), so a cookie set by another tab, a sibling
 * subdomain or a script cannot swap in a different challenge or port.
 */
export async function pendingCookieValue(
	pending: Pending,
	secret: string,
	now = Date.now(),
) {
	const payload = base64url(
		encoder.encode(
			JSON.stringify({ ...pending, exp: now + DESKTOP_SIGN_IN_WINDOW_MS }),
		),
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		await hmacKey(secret, "sign"),
		encoder.encode(payload),
	);
	return `${payload}.${base64url(signature)}`;
}

/** The pending sign-in from a request's cookies, or null when absent, unsigned, altered or expired. */
export async function readPendingCookie(
	cookieHeader: string | null,
	secret: string,
	now = Date.now(),
): Promise<Pending | null> {
	for (const part of (cookieHeader ?? "").split(";")) {
		const [name, ...rest] = part.trim().split("=");
		if (name !== PENDING_COOKIE) continue;
		try {
			const [payload, signature, extra] = rest.join("=").split(".");
			if (!payload || !signature || extra !== undefined) return null;
			// verify() compares in constant time.
			const valid = await crypto.subtle.verify(
				"HMAC",
				await hmacKey(secret, "verify"),
				Buffer.from(signature, "base64url"),
				encoder.encode(payload),
			);
			if (!valid) return null;
			const value = JSON.parse(
				Buffer.from(payload, "base64url").toString("utf8"),
			) as Pending & { exp?: number };
			if (typeof value.exp !== "number" || value.exp < now) return null;
			const port = handBack(value?.port);
			if (!isDesktopSignInToken(value?.challenge) || !port) return null;
			return {
				challenge: value.challenge,
				port,
				returnTo: safeReturnTo(value.returnTo),
			};
		} catch {
			return null;
		}
	}
	return null;
}

function pendingCookie(appUrl: string, value: string, maxAgeSeconds: number) {
	const secure = new URL(appUrl).protocol === "https:" ? "; Secure" : "";
	return `${PENDING_COOKIE}=${value}; Path=/api; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure}`;
}

/** What the browser's start link asks for; null when any part is unusable. */
export function parseStartQuery(url: URL): {
	readonly provider: DesktopSignInProvider | "email";
	readonly pending: Pending;
} | null {
	const provider = url.searchParams.get("provider");
	const challenge = url.searchParams.get("challenge");
	const port =
		url.searchParams.get("handBack") === APP_HAND_BACK
			? APP_HAND_BACK
			: loopbackPort(url.searchParams.get("port"));
	if (!port || !isDesktopSignInToken(challenge)) return null;
	// Email is the phone app's: the desktop app shows that form itself.
	const known =
		isDesktopSignInProvider(provider) ||
		(provider === "email" && port === APP_HAND_BACK);
	if (!known) return null;
	return {
		provider,
		pending: {
			challenge,
			port,
			returnTo: safeReturnTo(url.searchParams.get("returnTo")),
		},
	};
}

/** The part of Better Auth the start step uses (tests pass a fake). */
export type SocialStarter = (input: {
	body: {
		provider: DesktopSignInProvider;
		callbackURL: string;
		errorCallbackURL: string;
		disableRedirect: true;
	};
	headers: Headers;
	returnHeaders: true;
}) => Promise<{ headers: Headers; response: { url?: string } }>;

/**
 * GET DESKTOP_SIGN_IN_START, in the user's browser: starts GitHub's or
 * Google's sign-in exactly as the web page's button does (Better Auth's
 * state cookie and all), remembering the app's challenge for the finish.
 */
export async function startDesktopSignIn(
	request: Request,
	appUrl: string,
	signInSocial: SocialStarter,
	secret: string,
): Promise<Response> {
	const asked = parseStartQuery(new URL(request.url));
	if (!asked)
		return messagePage(
			400,
			"This sign-in link is not valid",
			"Go back to the ytimesy app and choose how to sign in again.",
		);
	const pending = pendingCookie(
		appUrl,
		await pendingCookieValue(asked.pending, secret),
		DESKTOP_SIGN_IN_WINDOW_MS / 1000,
	);
	if (asked.provider === "email") {
		const page = new URL("/auth/sign-in", appUrl);
		page.searchParams.set(RETURN_TO_PARAM, APP_SIGN_IN_RETURN);
		return new Response(null, {
			status: 302,
			headers: {
				Location: page.toString(),
				"Cache-Control": "no-store",
				"Set-Cookie": pending,
			},
		});
	}
	const finish = new URL(DESKTOP_SIGN_IN_FINISH, appUrl).toString();
	// A provider the server has not set up throws: a page, not a crash.
	const started = await signInSocial({
		body: {
			provider: asked.provider,
			callbackURL: finish,
			errorCallbackURL: `${finish}?failed=1`,
			disableRedirect: true,
		},
		headers: request.headers,
		returnHeaders: true,
	}).catch(() => null);
	if (!started?.response.url)
		return messagePage(
			503,
			"Sign-in is not available right now",
			"Go back to the ytimesy app and try again in a minute.",
		);
	const headers = new Headers({
		Location: started.response.url,
		"Cache-Control": "no-store",
	});
	for (const cookie of started.headers.getSetCookie())
		headers.append("Set-Cookie", cookie);
	headers.append("Set-Cookie", pending);
	return new Response(null, { status: 302, headers });
}

/** A plain page in the browser for the cases that cannot go back to the app. */
export function messagePage(status: number, title: string, detail: string) {
	const escapeHtml = (text: string) =>
		text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ytimesy</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#ededed;font:15px/1.5 system-ui,sans-serif}main{max-width:380px;padding:24px;text-align:center}h1{font-size:18px;font-weight:600;margin:0 0 8px}p{opacity:.7;margin:0}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></main></body></html>`,
		{
			status,
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				"Content-Security-Policy":
					"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
			},
		},
	);
}

type StoredCode = {
	readonly userId: string;
	readonly challenge: string;
	readonly returnTo: string;
};

/** The codes' records: Better Auth's verification table, by the code's hash. */
const codeIdentifier = async (code: string) =>
	`${VERIFICATION_PREFIX}${await desktopSignInChallenge(code)}`;

/**
 * Better Auth plugin: the two steps that need its session machinery.
 *
 * - GET /desktop/finish (in the browser, after the provider): one code for the
 *   account the browser just signed in as and the app's challenge, handed to
 *   the app on 127.0.0.1, or to the phone app through its scheme.
 * - GET /desktop/exchange (in the app's window, with its headers): the code and
 *   verifier become a new session of the app's own, set as Better Auth sets
 *   every session cookie.
 */
export function desktopSignIn(): BetterAuthPlugin {
	return {
		id: "ytimesy-desktop-sign-in",
		endpoints: {
			desktopSignInFinish: createAuthEndpoint(
				"/desktop/finish",
				{
					method: "GET",
					query: z.object({ failed: z.string().optional() }).optional(),
					metadata: { isAction: false },
				},
				async (c) => {
					const pending = await readPendingCookie(
						c.headers?.get("cookie") ?? null,
						c.context.secret,
					);
					if (!pending)
						return messagePage(
							400,
							"This sign-in has expired",
							"Go back to the ytimesy app and choose how to sign in again.",
						);
					// Spent: a second visit to this page finds nothing pending.
					c.setCookie(PENDING_COOKIE, "", {
						path: "/api",
						maxAge: 0,
						httpOnly: true,
						sameSite: "lax",
						secure: c.context.baseURL.startsWith("https:"),
					});
					const session = c.query?.failed
						? null
						: await getSessionFromCtx(c).catch(() => null);
					if (!session)
						throw c.redirect(
							handBackUrl(pending.port, { error: "sign_in_failed" }),
						);
					const code = randomDesktopSignInToken();
					const stored: StoredCode = {
						userId: session.user.id,
						challenge: pending.challenge,
						returnTo: pending.returnTo,
					};
					await c.context.internalAdapter.createVerificationValue({
						identifier: await codeIdentifier(code),
						value: JSON.stringify(stored),
						expiresAt: new Date(Date.now() + DESKTOP_SIGN_IN_CODE_TTL_MS),
					});
					throw c.redirect(handBackUrl(pending.port, { code }));
				},
			),
			desktopSignInExchange: createAuthEndpoint(
				"/desktop/exchange",
				{
					method: "GET",
					requireHeaders: true,
					metadata: { isAction: false },
				},
				async (c) => {
					const fromPhone = c.headers?.get(APP_EXCHANGE_HEADER) === "1";
					const failed = () =>
						fromPhone
							? new APIError("UNAUTHORIZED", {
									message: "Sign-in did not finish. Try again.",
								})
							: c.redirect(
									new URL("/auth/sign-in", c.context.baseURL).toString(),
								);
					const code = c.headers?.get(DESKTOP_EXCHANGE_HEADER.code);
					const verifier = c.headers?.get(DESKTOP_EXCHANGE_HEADER.verifier);
					// Only the app's window sends these headers: no link or
					// cross-site page can make a browser spend a code.
					if (!isDesktopSignInToken(code) || !isDesktopSignInToken(verifier))
						throw failed();
					const consumed =
						await c.context.internalAdapter.consumeVerificationValue(
							await codeIdentifier(code),
						);
					let stored: StoredCode | null = null;
					try {
						stored = consumed
							? (JSON.parse(consumed.value) as StoredCode)
							: null;
					} catch {
						stored = null;
					}
					if (
						!stored ||
						stored.challenge !== (await desktopSignInChallenge(verifier))
					)
						throw failed();
					const user = await c.context.internalAdapter.findUserById(
						stored.userId,
					);
					if (!user) throw failed();
					const session = await c.context.internalAdapter.createSession(
						user.id,
					);
					await setSessionCookie(c, { session, user });
					if (fromPhone) return c.json({ signedIn: true });
					throw c.redirect(
						new URL(
							safeReturnTo(stored.returnTo),
							c.context.baseURL,
						).toString(),
					);
				},
			),
		},
	} satisfies BetterAuthPlugin;
}
