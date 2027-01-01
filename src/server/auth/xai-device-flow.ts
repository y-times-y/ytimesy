import { z } from "zod";
import {
	postXaiOAuth,
	XAI_DEVICE_GRANT,
	XAI_OAUTH_CLIENT_ID,
	XAI_OAUTH_REFERRER,
	XAI_OAUTH_SCOPE,
	type XaiTokenResponse,
	xaiOAuthJson,
	xaiTokenResponse,
} from "./xai-oauth";

/**
 * xAI's device authorization grant (RFC 8628), for both places that sign in
 * with it: the cloud (xai-device-login.ts) and the desktop app for the chats
 * on its computer (grok-sign-in.ts). No storage and no timers: the callers
 * keep the code and decide when to ask again.
 */
export type XaiDeviceCode = {
	readonly deviceCode: string;
	readonly userCode: string;
	/** Opens xAI's page; carries the code when xAI sends one. */
	readonly verificationUrl: string;
	readonly intervalMs: number;
	readonly expiresAt: number;
};

export type XaiDevicePoll =
	| { readonly status: "waiting"; readonly slowDown?: true }
	| {
			readonly status: "approved";
			readonly tokens: XaiTokenResponse & { readonly refresh_token: string };
	  }
	| { readonly status: "failed"; readonly message: string };

const LOGIN_LIFETIME_MS = 15 * 60_000;
/** OpenCode and Kilo wait this much past xAI's interval between polls. */
export const XAI_POLL_SAFETY_MARGIN_MS = 3_000;
/** RFC 8628 §3.5: slow_down adds this to the interval. */
export const XAI_SLOW_DOWN_MS = 5_000;
export const XAI_CODE_EXPIRED = "The xAI code expired. Sign in again.";

const deviceCodeResponse = z.object({
	device_code: z.string().min(1),
	user_code: z.string().min(1),
	verification_uri: z.string().url(),
	verification_uri_complete: z.string().url().nullish(),
	expires_in: z.number().positive().nullish(),
	interval: z.number().positive().nullish(),
});
const deviceError = z.object({
	error: z.string().optional(),
	error_description: z.string().optional(),
});

/** Only an https link on xAI's own domain is shown to the user. */
function xaiPage(value: string): string {
	const url = new URL(value);
	if (
		url.protocol !== "https:" ||
		!(url.hostname === "x.ai" || url.hostname.endsWith(".x.ai"))
	)
		throw new Error("xAI sign-in returned an unexpected page.");
	return url.href;
}

/** A code to approve at xAI. */
export async function requestXaiDeviceCode(
	fetcher?: typeof fetch,
	now = Date.now(),
): Promise<XaiDeviceCode> {
	let response: Response;
	try {
		// OpenCode's device request: client_id, scope and its referrer.
		response = await postXaiOAuth(
			"/device/code",
			{
				client_id: XAI_OAUTH_CLIENT_ID,
				scope: XAI_OAUTH_SCOPE,
				referrer: XAI_OAUTH_REFERRER,
			},
			fetcher,
		);
	} catch {
		throw new Error("Could not reach xAI; retry shortly.");
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		throw new Error("Could not start xAI sign-in; retry shortly.");
	}
	const code = deviceCodeResponse.parse(await xaiOAuthJson(response));
	return {
		deviceCode: code.device_code,
		userCode: code.user_code,
		verificationUrl: xaiPage(
			code.verification_uri_complete ?? code.verification_uri,
		),
		intervalMs: Math.max((code.interval ?? 5) * 1000, 1000),
		expiresAt:
			now + Math.min((code.expires_in ?? 300) * 1000, LOGIN_LIFETIME_MS),
	};
}

/** Asks xAI once whether the code was approved. */
export async function pollXaiDeviceCode(
	deviceCode: string,
	fetcher?: typeof fetch,
): Promise<XaiDevicePoll> {
	let poll: Response;
	try {
		poll = await postXaiOAuth(
			"/token",
			{
				grant_type: XAI_DEVICE_GRANT,
				client_id: XAI_OAUTH_CLIENT_ID,
				device_code: deviceCode,
			},
			fetcher,
		);
	} catch {
		// Unreachable for now: asked again next interval.
		return { status: "waiting" };
	}
	if (!poll.ok) {
		const error = deviceError.safeParse(
			await xaiOAuthJson(poll).catch(() => ({})),
		);
		const code = error.success ? error.data.error : undefined;
		if (code === "authorization_pending") return { status: "waiting" };
		if (code === "slow_down") return { status: "waiting", slowDown: true };
		return {
			status: "failed",
			message:
				code === "access_denied" || code === "authorization_denied"
					? "xAI sign-in was declined. Sign in again."
					: code === "expired_token"
						? XAI_CODE_EXPIRED
						: "xAI sign-in could not be completed. Sign in again.",
		};
	}
	const tokens = xaiTokenResponse.safeParse(
		await xaiOAuthJson(poll).catch(() => null),
	);
	if (!tokens.success || !tokens.data.refresh_token)
		return {
			status: "failed",
			message: "xAI returned an incomplete sign-in. Sign in again.",
		};
	return {
		status: "approved",
		tokens: { ...tokens.data, refresh_token: tokens.data.refresh_token },
	};
}
