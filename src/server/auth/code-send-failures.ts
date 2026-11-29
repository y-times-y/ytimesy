import { APIError, createAuthMiddleware } from "better-auth/api";

/**
 * Better Auth runs a verification-code send in `runInBackgroundOrAwait`, which
 * logs and swallows its errors: the code was already stored, the request
 * answered "sent", and nothing was queued. The hook records the failure here
 * (by address, in this isolate) and an after-hook on the same request turns it
 * into an error response the page can show.
 */
const failures = new Map<string, number>();
const FAILURE_TTL_MS = 60_000;

export function recordCodeSendFailure(email: string, now = Date.now()) {
	failures.set(email.toLowerCase(), now);
}

export function takeCodeSendFailure(email: string, now = Date.now()) {
	const at = failures.get(email.toLowerCase());
	failures.delete(email.toLowerCase());
	for (const [key, when] of failures)
		if (now - when > FAILURE_TTL_MS) failures.delete(key);
	return at !== undefined && now - at <= FAILURE_TTL_MS;
}

const CODE_PATHS = new Set([
	"/email-otp/send-verification-otp",
	"/sign-up/email",
	"/sign-in/email",
]);

export const CODE_SEND_FAILED_MESSAGE =
	"We couldn't send the code. Please try again in a moment.";

export const codeSendFailureHook = createAuthMiddleware(async (ctx) => {
	if (!CODE_PATHS.has(ctx.path)) return;
	const email = (ctx.body as { email?: unknown } | undefined)?.email;
	if (typeof email !== "string" || !takeCodeSendFailure(email)) return;
	throw APIError.from("SERVICE_UNAVAILABLE", {
		code: "EMAIL_SEND_FAILED",
		message: CODE_SEND_FAILED_MESSAGE,
	});
});
