import {
	ClaudeSubscriptionLimitReached,
	SubscriptionUsageLimitReached,
} from "./api-turn-failure";

/**
 * Why a model route cannot run now, typed, so every refusal names the real
 * reason instead of a bare "no model" (the owner's bug of 2026-12-14). One
 * text per reason: what happened and what the person can do about it.
 */
export type RouteUnavailable =
	/** A plan's usage window is used up; it resets at `resetsAt` (null: unknown). */
	| {
			readonly kind: "usage-limit";
			readonly plan: "Claude" | "ChatGPT";
			readonly resetsAt: number | null;
	  }
	/** A login on the computer has expired or cannot be read: sign in again. */
	| { readonly kind: "login-expired"; readonly login: "codex-cli" }
	/** The Claude Code CLI on the computer is signed out. */
	| { readonly kind: "signed-out"; readonly login: "claude-code" }
	/** No login at all, on the computer or on the account. */
	| { readonly kind: "no-login"; readonly where: "computer" | "account" }
	/** The computer has not reported what it runs (its app is closed or starting). */
	| { readonly kind: "not-reported" };

function inMinutes(resetsAt: number, now: number) {
	const minutes = Math.max(1, Math.ceil((resetsAt - now) / 60_000));
	return minutes >= 60
		? `${Math.floor(minutes / 60)} h ${minutes % 60} min`
		: `${minutes} min`;
}

/** "2026-12-14T22:10Z": the reset in UTC, minutes only, so any reader can place it. */
function utcMinute(at: number) {
	return `${new Date(at).toISOString().slice(0, 16)}Z`;
}

export function routeUnavailableText(
	reason: RouteUnavailable,
	now = Date.now(),
): string {
	switch (reason.kind) {
		case "usage-limit":
			return `your ${reason.plan} plan hit its usage limit; ${
				reason.resetsAt
					? `it resets in ${inMinutes(reason.resetsAt, now)} (${utcMinute(reason.resetsAt)})`
					: "it resets when its usage window renews"
			}. Pick a model on another login meanwhile`;
		case "login-expired":
			return "the ChatGPT login of the Codex CLI on this computer is not in use: it has expired or cannot be read (run `codex login` again), or it was turned off in Settings > This computer";
		case "signed-out":
			return "Claude Code on this computer is signed out: run `claude` in a terminal and sign in again (or /login inside it)";
		case "no-login":
			return reason.where === "computer"
				? "there is no model login on this computer: no Claude Code sign-in, no ChatGPT (Codex) sign-in and no API key. Sign in to Claude Code or Codex, or add a key, in Settings > This computer"
				: "this account has no model sign-in or key: no ChatGPT or Claude plan is signed in and no API key is saved. Connect one in Settings > Models";
		case "not-reported":
			return "this computer has not reported its models yet: the ytimesy app on it is closed or still starting. Open the app there";
	}
}

/** The local provider a plan's usage limit stops, and its reset, from a failed turn's error. */
export function planLimitOf(
	error: unknown,
): { provider: "claude-code" | "codex"; resetsAt: number | null } | null {
	for (
		let current: unknown = error, depth = 0;
		current && depth < 8;
		current = (current as { cause?: unknown }).cause, depth++
	) {
		if (current instanceof ClaudeSubscriptionLimitReached)
			return {
				provider: "claude-code",
				resetsAt: current.resetsAt?.getTime() ?? null,
			};
		if (current instanceof SubscriptionUsageLimitReached)
			return {
				provider: "codex",
				resetsAt: current.resetsAt?.getTime() ?? null,
			};
	}
	return null;
}
