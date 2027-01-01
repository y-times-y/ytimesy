import { z } from "zod";
import { XaiSubscriptionUnavailable } from "#/domain/api-turn-failure";
import {
	modelRefusedResponse,
	xaiForbiddenVerdict,
	xaiRefreshRejected,
} from "#/domain/xai-subscription";
import {
	postXaiOAuth,
	XAI_OAUTH_CLIENT_ID,
	type XaiTokenResponse,
	xaiOAuthJson,
	xaiTokenExpiresAt,
	xaiTokenResponse,
} from "../auth/xai-oauth";

/**
 * Grok on the user's own xAI sign-in, from their computer: made in the app
 * (grok-sign-in.ts) or taken from the login the Grok CLI keeps in
 * ~/.grok/auth.json (xAI's public OAuth client, the same one the cloud's Grok
 * plan sign-in uses), it is kept in this computer's keychain, and a local chat's requests to api.x.ai carry its access token, refreshed with
 * the refresh grant. Nothing of the login reaches ytimesy.
 */
export type XaiLocalLogin = {
	readonly accessToken: string;
	readonly refreshToken: string;
	/** When the access token expires (epoch ms); 0 when unknown. */
	readonly expiresAt: number;
	/** When its tokens were last renewed (epoch ms); absent when not known. */
	readonly renewedAt?: number;
};

const REFRESH_SKEW_MS = 2 * 60_000;

/** Said when xAI no longer accepts the saved sign-in. */
export class XaiLoginExpired extends Error {
	constructor() {
		super(
			"Your Grok sign-in expired. Sign in with Grok again in Settings > This computer.",
		);
		this.name = "XaiLoginExpired";
	}
}

const stored = z.object({
	accessToken: z.string().min(1),
	refreshToken: z.string().min(1),
	expiresAt: z.number(),
	renewedAt: z.number().optional(),
});

/** The stored form of a sign-in (it is kept as the "xai" key's value). */
export function xaiLoginJson(login: XaiLocalLogin): string {
	return JSON.stringify({
		accessToken: login.accessToken,
		refreshToken: login.refreshToken,
		expiresAt: login.expiresAt,
		...(login.renewedAt === undefined ? {} : { renewedAt: login.renewedAt }),
	});
}

/** The sign-in with the tokens xAI just gave for it. */
export function renewedXaiLogin(
	before: Pick<XaiLocalLogin, "refreshToken">,
	tokens: XaiTokenResponse,
	now = Date.now(),
): XaiLocalLogin {
	return {
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token ?? before.refreshToken,
		expiresAt: xaiTokenExpiresAt(tokens, now),
		renewedAt: now,
	};
}

/** A stored sign-in, or null when the value is an API key (or anything else). */
export function parseXaiLogin(value: string): XaiLocalLogin | null {
	if (!value.startsWith("{")) return null;
	try {
		return stored.parse(JSON.parse(value));
	} catch {
		return null;
	}
}

/**
 * The xAI login in the Grok CLI's auth file, or null when it holds none we
 * can use (an API-key login, another issuer, no refresh token).
 */
export function grokCliLogin(parsed: unknown): XaiLocalLogin | null {
	if (!parsed || typeof parsed !== "object") return null;
	for (const entry of Object.values(parsed as Record<string, unknown>)) {
		if (!entry || typeof entry !== "object") continue;
		const value = entry as Record<string, unknown>;
		if (
			typeof value.key !== "string" ||
			typeof value.refresh_token !== "string" ||
			typeof value.oidc_issuer !== "string" ||
			!value.key ||
			!value.refresh_token ||
			new URL(value.oidc_issuer).hostname !== "auth.x.ai"
		)
			continue;
		const expires =
			typeof value.expires_at === "string" ? Date.parse(value.expires_at) : 0;
		return {
			accessToken: value.key,
			refreshToken: value.refresh_token,
			expiresAt: Number.isFinite(expires) ? expires : 0,
		};
	}
	return null;
}

/** The refresh grant at auth.x.ai; a spent or revoked token is XaiLoginExpired. */
export async function refreshXaiLogin(
	refreshToken: string,
	fetcher?: typeof fetch,
): Promise<XaiTokenResponse> {
	const response = await postXaiOAuth(
		"/token",
		{
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: XAI_OAUTH_CLIENT_ID,
		},
		fetcher,
	);
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		if (xaiRefreshRejected(response.status, body)) throw new XaiLoginExpired();
		throw new Error(
			`xAI could not refresh the Grok sign-in (${response.status}).`,
		);
	}
	return xaiTokenResponse.parse(await xaiOAuthJson(response));
}

/** xAI's answer, unless it says the plan is used up (a 403 in its words, read as the cloud does). */
async function unlessSpent(response: Response): Promise<Response> {
	if (response.status !== 403) return response;
	const body = await response
		.clone()
		.text()
		.catch(() => "");
	const verdict = xaiForbiddenVerdict(body);
	if (verdict === "usage-limit")
		throw new XaiSubscriptionUnavailable("usage-limit");
	if (verdict === "model-refused") return modelRefusedResponse(body);
	return response;
}

/**
 * A fetch whose requests carry the sign-in's access token: refreshed before
 * it expires, and once more when xAI answers 401. `renew` gives the
 * sign-in to go on with, by the refresh token it had: the app renews for all
 * its chats in one place, since each renewal retires the token before it.
 */
export function deviceXaiFetch(input: {
	readonly login: XaiLocalLogin;
	readonly renew: (refreshToken: string) => Promise<XaiLocalLogin>;
	readonly transport?: typeof fetch;
}): typeof fetch {
	const transport = input.transport ?? globalThis.fetch;
	let current = input.login;
	let renewing: Promise<XaiLocalLogin> | undefined;
	const renew = () => {
		renewing ??= (async () => {
			current = await input.renew(current.refreshToken);
			return current;
		})().finally(() => {
			renewing = undefined;
		});
		return renewing;
	};
	const send = (
		request: Parameters<typeof fetch>[0],
		init: RequestInit | undefined,
		token: string,
	) => {
		const headers = new Headers(
			request instanceof Request ? request.headers : undefined,
		);
		new Headers(init?.headers).forEach((value, key) => {
			headers.set(key, value);
		});
		headers.set("authorization", `Bearer ${token}`);
		return transport(request, { ...init, headers });
	};
	return (async (request, init) => {
		let used = current;
		if (used.expiresAt < Date.now() + REFRESH_SKEW_MS) used = await renew();
		const response = await send(request, init, used.accessToken);
		if (response.status === 403) return unlessSpent(response);
		if (response.status !== 401) return response;
		// A body that can be sent again (the SDKs send JSON strings) is retried.
		if (init?.body !== undefined && typeof init.body !== "string")
			return response;
		await response.body?.cancel().catch(() => undefined);
		const fresh =
			current.accessToken === used.accessToken ? await renew() : current;
		return unlessSpent(await send(request, init, fresh.accessToken));
	}) as typeof fetch;
}
