import type { LocalChatsState } from "../../../../src/domain/desktop-bridge.ts";
import {
	pollXaiDeviceCode,
	requestXaiDeviceCode,
	XAI_CODE_EXPIRED,
	XAI_POLL_SAFETY_MARGIN_MS,
	XAI_SLOW_DOWN_MS,
	type XaiDeviceCode,
} from "../../../../src/server/auth/xai-device-flow.ts";
import {
	parseXaiLogin,
	refreshXaiLogin,
	renewedXaiLogin,
	type XaiLocalLogin,
	XaiLoginExpired,
	xaiLoginJson,
} from "../../../../src/server/jobs/device-xai.ts";

const DAY_MS = 24 * 60 * 60_000;
/**
 * A sign-in nobody uses ends at xAI after a time it does not tell: one was
 * still good after 7 days and refused after 90. Renewed when it is this old,
 * up to a day later so that computers do not all ask at once.
 */
const RENEW_AFTER_MS = 3 * DAY_MS;
/** How long an access token lasts; dates a sign-in kept by an app that did not note its renewals. */
const TOKEN_LIFETIME_MS = 6 * 60 * 60_000;
/** A token with less time left than this is renewed rather than handed out. */
const FRESH_MS = 2 * 60_000;

type GrokSignInState = NonNullable<LocalChatsState["grokSignIn"]>;

/**
 * This computer's Grok sign-in: made here with a code approved at xAI (so it
 * is never the Grok CLI's own), and the only place that renews it. Each
 * renewal retires the token before it, so two at once could end the sign-in:
 * the chats ask for theirs here (runner-worker.ts), and the background one
 * goes the same way.
 */
export function createGrokSignIn(input: {
	/** The stored key or sign-in ("xai"). */
	readonly key: () => string | undefined;
	readonly save: (login: string) => Promise<void>;
	/** Whether xAI ended the last sign-in and nothing took its place. */
	readonly signedOut: () => boolean;
	/** xAI refused the stored sign-in: it goes, and this is remembered. */
	readonly endSignIn: () => Promise<void>;
	/** The state shown to the person changed. */
	readonly changed: () => void;
	/** The same sign-in has new tokens. */
	readonly renewed: () => void;
	/** A new sign-in was made here. */
	readonly signedIn: () => void;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly random?: () => number;
}) {
	const now = input.now ?? Date.now;
	const renewAfter = RENEW_AFTER_MS + (input.random ?? Math.random)() * DAY_MS;

	let pending: XaiDeviceCode | undefined;
	let starting: Promise<void> | undefined;
	let failed: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;

	/** Tokens the keychain did not take: still the only ones xAI accepts. */
	let unsaved:
		| { readonly over: string; readonly login: XaiLocalLogin }
		| undefined;
	const held = (): XaiLocalLogin | null => {
		const key = input.key();
		if (!key) return null;
		return unsaved?.over === key ? unsaved.login : parseXaiLogin(key);
	};
	const keep = async (over: string, login: XaiLocalLogin) => {
		try {
			await input.save(xaiLoginJson(login));
			unsaved = undefined;
		} catch {
			unsaved = { over, login };
		}
	};

	let renewing: Promise<XaiLocalLogin> | undefined;
	const renewNow = () => {
		renewing ??= (async () => {
			const key = input.key();
			const login = held();
			if (!key || !login) throw new XaiLoginExpired();
			try {
				const next = renewedXaiLogin(
					login,
					await refreshXaiLogin(login.refreshToken, input.fetch),
					now(),
				);
				// The person may have signed out or added a key meanwhile.
				if (input.key() === key) {
					await keep(key, next);
					input.renewed();
				}
				return next;
			} catch (error) {
				if (error instanceof XaiLoginExpired && input.key() === key) {
					unsaved = undefined;
					await input.endSignIn();
					input.changed();
				}
				throw error;
			}
		})().finally(() => {
			renewing = undefined;
		});
		return renewing;
	};

	const stopWaiting = () => {
		clearTimeout(timer);
		pending = undefined;
	};
	const poll = async (code: XaiDeviceCode, intervalMs: number) => {
		const result =
			now() >= code.expiresAt
				? ({ status: "failed", message: XAI_CODE_EXPIRED } as const)
				: await pollXaiDeviceCode(code.deviceCode, input.fetch);
		if (pending !== code) return;
		if (result.status === "waiting") {
			const next = intervalMs + (result.slowDown ? XAI_SLOW_DOWN_MS : 0);
			timer = setTimeout(
				() => void poll(code, next),
				next + XAI_POLL_SAFETY_MARGIN_MS,
			);
			return;
		}
		stopWaiting();
		if (result.status === "failed") failed = result.message;
		else
			try {
				await input.save(
					xaiLoginJson(
						renewedXaiLogin(
							{ refreshToken: result.tokens.refresh_token },
							result.tokens,
							now(),
						),
					),
				);
				input.signedIn();
			} catch {
				failed = "The sign-in could not be saved. Sign in again.";
			}
		input.changed();
	};

	return {
		state: (): GrokSignInState =>
			pending
				? {
						status: "pending",
						userCode: pending.userCode,
						verificationUrl: pending.verificationUrl,
					}
				: failed
					? { status: "failed", message: failed }
					: { status: input.signedOut() ? "signed-out" : "ready" },
		/** Asks xAI for a code and waits for its approval; finishes by itself. */
		signIn(): Promise<void> {
			if (pending) return Promise.resolve();
			starting ??= (async () => {
				failed = undefined;
				const code = await requestXaiDeviceCode(input.fetch, now());
				pending = code;
				timer = setTimeout(
					() => void poll(code, code.intervalMs),
					code.intervalMs + XAI_POLL_SAFETY_MARGIN_MS,
				);
			})().finally(() => {
				starting = undefined;
			});
			return starting;
		},
		/** A key or another login took its place, or the app is closing. */
		cancel() {
			stopWaiting();
			failed = undefined;
		},
		/** The sign-in for a chat whose token `refreshToken` came with ran out or was refused. */
		async renew(refreshToken: string): Promise<XaiLocalLogin> {
			const login = held();
			// Renewed since that chat began: it gets what is kept now.
			if (
				login &&
				login.refreshToken !== refreshToken &&
				login.expiresAt > now() + FRESH_MS
			)
				return login;
			return renewNow();
		},
		/** Renews a sign-in nobody used for some days. A failure is tried again at the next look. */
		async keepAlive(): Promise<void> {
			const key = input.key();
			const login = held();
			if (!key || !login) return;
			if (unsaved?.over === key) {
				await keep(key, login);
				return;
			}
			const renewedAt = login.renewedAt ?? login.expiresAt - TOKEN_LIFETIME_MS;
			if (now() - renewedAt < renewAfter) return;
			await renewNow().catch(() => undefined);
		},
	};
}
