import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readBoundedRequestBody } from "#/domain/bounded-request-body";
import {
	catalogSchema,
	selectCodexModel,
	supportsFast,
} from "#/domain/codex-catalog";
import { PINNED_CODEX_CLI_VERSION } from "#/domain/guest-cli-pin";
import type { LocalPlanModel } from "#/domain/local-route";
import { isRetiredModel } from "#/domain/retired-model";
import { promptCacheScopeKey } from "../adapters/api-prompt-cache";
import { CODEX_BACKEND } from "../adapters/codex-subscription-runtime";
import {
	codexAccessTokenExpiresAt,
	codexPlanType,
	managedAuth,
	refreshManagedCodexAuth,
} from "../auth/codex-managed-auth";
import { CODEX_OAUTH_CLIENT_ID, CODEX_OAUTH_ISSUER } from "../auth/codex-oauth";
import type { ApiModelAccess } from "../services/api-agent-runtime";

/**
 * Codex on the user's ChatGPT plan, from their own computer
 * (docs/local-execution.md, "Logins"). The desktop app signs in to ChatGPT
 * with the device-code flow the cloud uses (codex-device-login.ts), keeps the
 * login in this computer's keychain, and a local chat's turn calls ChatGPT's
 * Codex backend with it directly. Nothing of the login reaches ytimesy: the
 * turn's request is built by the same Codex runtime a turn runner box uses
 * (boxCodexRuntime), with this module in place of the edge's token proxy.
 */
export type DeviceCodexLogin = ReturnType<typeof managedAuth>;

/** A sign-in waiting for the user to approve its code at auth.openai.com. */
export type PendingCodexSignIn = {
	readonly deviceAuthId: string;
	readonly userCode: string;
	readonly verificationUrl: string;
	readonly intervalSeconds: number;
	readonly expiresAt: number;
};

const VERIFICATION_URL = `${CODEX_OAUTH_ISSUER}/codex/device`;
const SIGN_IN_LIFETIME_MS = 15 * 60_000;
const TIMEOUT_MS = 15_000;

const userCodeResponse = z.object({
	device_auth_id: z.string().min(1),
	user_code: z.string().min(1).optional(),
	usercode: z.string().min(1).optional(),
	interval: z.union([z.string(), z.number()]).optional(),
	expires_at: z.string().optional(),
});
const approvedResponse = z.object({
	authorization_code: z.string().min(1),
	code_verifier: z.string().min(1),
});
const exchangedTokens = z.object({
	id_token: z.string().min(1),
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
});

function post(
	fetcher: typeof fetch,
	path: string,
	body: Record<string, string>,
	form = false,
) {
	return fetcher(`${CODEX_OAUTH_ISSUER}${path}`, {
		method: "POST",
		headers: {
			"content-type": form
				? "application/x-www-form-urlencoded"
				: "application/json",
		},
		body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
		redirect: "manual",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
}

const json = async (response: Response, maximumBytes = 64 * 1024) =>
	JSON.parse(await readBoundedRequestBody(response, maximumBytes));

/**
 * ChatGPT's model catalog carries every model's instructions: about 650 KB
 * for one plan, far past a sign-in answer's 64 KB. 8 MB still bounds a bad
 * answer.
 */
const CATALOG_MAX_BYTES = 8 * 1024 * 1024;

/** ChatGPT's account id rides in the token claims, as the Codex CLI reads it. */
function chatgptAccountId(...jwts: readonly string[]) {
	for (const jwt of jwts) {
		try {
			const claims = JSON.parse(
				Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString(),
			) as Record<string, unknown>;
			const account = claims["https://api.openai.com/auth"] as
				| Record<string, unknown>
				| undefined;
			if (typeof account?.chatgpt_account_id === "string")
				return account.chatgpt_account_id;
		} catch {
			// The next token; managedAuth refuses a login without an account.
		}
	}
	return "";
}

/** Starts a ChatGPT sign-in: the code the user approves at auth.openai.com. */
export async function startCodexSignIn(
	fetcher: typeof fetch = fetch,
	now = Date.now(),
): Promise<PendingCodexSignIn> {
	const response = await post(fetcher, "/api/accounts/deviceauth/usercode", {
		client_id: CODEX_OAUTH_CLIENT_ID,
	});
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		throw new Error(
			response.status === 404
				? "ChatGPT device sign-in is not available right now."
				: "Could not start ChatGPT sign-in; retry shortly.",
		);
	}
	const code = userCodeResponse.parse(await json(response));
	const userCode = code.user_code ?? code.usercode;
	if (!userCode) throw new Error("ChatGPT sign-in returned no code.");
	const reported = code.expires_at ? Date.parse(code.expires_at) : Number.NaN;
	return {
		deviceAuthId: code.device_auth_id,
		userCode,
		verificationUrl: VERIFICATION_URL,
		intervalSeconds: Math.max(Number(code.interval) || 5, 1),
		expiresAt: Math.min(
			Number.isFinite(reported) ? reported : Number.POSITIVE_INFINITY,
			now + SIGN_IN_LIFETIME_MS,
		),
	};
}

/**
 * Checks once whether the user approved the code: still waiting, or the
 * login (to keep in the keychain), or why it failed.
 */
export async function pollCodexSignIn(
	pending: PendingCodexSignIn,
	fetcher: typeof fetch = fetch,
	now = Date.now(),
): Promise<
	| { readonly status: "pending" }
	| { readonly status: "connected"; readonly login: DeviceCodexLogin }
	| { readonly status: "failed"; readonly message: string }
> {
	if (pending.expiresAt <= now)
		return {
			status: "failed",
			message: "The ChatGPT sign-in code expired. Sign in again.",
		};
	const poll = await post(fetcher, "/api/accounts/deviceauth/token", {
		device_auth_id: pending.deviceAuthId,
		user_code: pending.userCode,
	});
	// The issuer answers 403/404 until the user approves the code.
	if (poll.status === 403 || poll.status === 404) {
		await poll.body?.cancel().catch(() => {});
		return { status: "pending" };
	}
	if (!poll.ok) {
		await poll.body?.cancel().catch(() => {});
		return {
			status: "failed",
			message: "ChatGPT sign-in was not approved. Sign in again.",
		};
	}
	const approved = approvedResponse.parse(await json(poll));
	const exchange = await post(
		fetcher,
		"/oauth/token",
		{
			grant_type: "authorization_code",
			code: approved.authorization_code,
			redirect_uri: `${CODEX_OAUTH_ISSUER}/deviceauth/callback`,
			client_id: CODEX_OAUTH_CLIENT_ID,
			code_verifier: approved.code_verifier,
		},
		true,
	);
	if (!exchange.ok) {
		await exchange.body?.cancel().catch(() => {});
		return {
			status: "failed",
			message: "ChatGPT sign-in could not be completed. Sign in again.",
		};
	}
	const tokens = exchangedTokens.parse(await json(exchange));
	const login = managedAuth({
		auth_mode: "chatgpt",
		tokens: {
			id_token: tokens.id_token,
			access_token: tokens.access_token,
			refresh_token: tokens.refresh_token,
			account_id: chatgptAccountId(tokens.id_token, tokens.access_token),
		},
	});
	if (codexAccessTokenExpiresAt(login) < now + 60_000)
		return {
			status: "failed",
			message: "ChatGPT returned an expired login. Sign in again.",
		};
	return { status: "connected", login };
}

/** What the settings show for a login: the plan, never a token. */
export function codexLoginSummary(login: DeviceCodexLogin) {
	return { plan: codexPlanType(login) };
}

/**
 * A local chat's model access on the ChatGPT plan: requests go to ChatGPT's
 * Codex backend with this computer's login, refreshed when it is about to
 * expire or is refused (and saved back to the keychain); the model choice is
 * made from the account's own catalog, as the edge makes it for a box.
 */
export function deviceCodexAccess(input: {
	readonly login: DeviceCodexLogin;
	/** Keeps a refreshed login (the keychain). */
	readonly save: (login: DeviceCodexLogin) => Promise<void>;
	readonly userId: string;
	readonly fetch?: typeof fetch;
	/** Tests: the refresh grant. */
	readonly refresh?: typeof refreshManagedCodexAuth;
	readonly now?: () => number;
}): ApiModelAccess {
	const fetcher = input.fetch ?? fetch;
	const now = input.now ?? Date.now;
	let login = input.login;
	let refreshing: Promise<DeviceCodexLogin> | undefined;
	const refresh = () => {
		refreshing ??= (input.refresh ?? refreshManagedCodexAuth)(login)
			.then(async (next) => {
				login = next;
				await input.save(next);
				return next;
			})
			.finally(() => {
				refreshing = undefined;
			});
		return refreshing;
	};
	const fresh = async () => {
		if (codexAccessTokenExpiresAt(login) < now() + 5 * 60_000) await refresh();
		return login;
	};
	const send = async (
		url: string,
		init: RequestInit | undefined,
		current: DeviceCodexLogin,
	) => {
		const headers = new Headers(init?.headers);
		headers.set("Authorization", `Bearer ${current.tokens.access_token}`);
		headers.set("ChatGPT-Account-ID", current.tokens.account_id);
		headers.set("User-Agent", "ytimesy/1.0");
		return fetcher(url, { ...init, headers, redirect: "manual" });
	};
	/** Only ChatGPT's Codex backend gets the login. */
	const authorized: typeof fetch = async (target, init) => {
		const url = String(target instanceof Request ? target.url : target);
		if (!url.startsWith(`${CODEX_BACKEND}/codex/`))
			throw new Error("Unexpected subscription destination.");
		const response = await send(url, init, await fresh());
		if (response.status !== 401) return response;
		// A refused token: refreshed once, the request sent again.
		await response.body?.cancel().catch(() => {});
		return send(url, init, await refresh());
	};
	let catalog: Promise<z.infer<typeof catalogSchema>> | undefined;
	const loadCatalog = () => {
		catalog ??= authorized(
			`${CODEX_BACKEND}/codex/models?client_version=${PINNED_CODEX_CLI_VERSION}`,
			{ method: "GET", headers: { Accept: "application/json" } },
		)
			.then(async (response) => {
				if (!response.ok)
					throw new Error(
						`ChatGPT's model list failed (${response.status}); sign in to ChatGPT again in Settings › This computer if it persists.`,
					);
				return catalogSchema.parse(await json(response, CATALOG_MAX_BYTES));
			})
			.catch((error: unknown) => {
				catalog = undefined;
				throw error;
			});
		return catalog;
	};
	return {
		loadConnection: async () => null,
		baseUrl: CODEX_BACKEND,
		// The SDK needs one to build a request; `fetch` sets the real login.
		apiKey: "chatgpt-login-on-this-computer",
		fetch: authorized,
		codexSelection: async (selection) => {
			const { selected, effort } = selectCodexModel(await loadCatalog(), {
				modelId: selection.modelId,
				reasoning: selection.reasoning,
				fast: selection.fast,
				alternateContext: selection.alternateContext,
			});
			return {
				selected,
				effort,
				cacheKey: promptCacheScopeKey({
					userId: input.userId,
					connectionId: `codex-subscription:${login.tokens.account_id}`,
					scopeId: selection.cacheScopeId || randomUUID(),
				}),
			};
		},
	};
}

/**
 * The plan's models for the picker, from the account's own catalog with the
 * cloud's rules (codexSubscriptionCatalog): visible, not retired, in order.
 */
export async function codexPlanModels(
	login: DeviceCodexLogin,
	save: (login: DeviceCodexLogin) => Promise<void>,
	fetcher: typeof fetch = fetch,
	/** The refresh grant; one that throws reads with the login as it is or not at all. */
	refresh?: typeof refreshManagedCodexAuth,
): Promise<LocalPlanModel[]> {
	const access = deviceCodexAccess({
		login: managedAuth(login),
		save,
		userId: "this-computer",
		fetch: fetcher,
		...(refresh ? { refresh } : {}),
	});
	const response = await access.fetch(
		`${CODEX_BACKEND}/codex/models?client_version=${PINNED_CODEX_CLI_VERSION}`,
		{ method: "GET", headers: { Accept: "application/json" } },
	);
	if (!response.ok)
		throw new Error(`ChatGPT's model list failed (${response.status}).`);
	const catalog = catalogSchema.parse(await json(response, CATALOG_MAX_BYTES));
	return catalog.models
		.filter((row) => row.visibility !== "hide" && !isRetiredModel(row.slug))
		.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
		.map((row) => ({
			id: row.slug,
			label: row.display_name ?? row.slug,
			...(supportsFast(row) ? { fast: true } : {}),
		}));
}
