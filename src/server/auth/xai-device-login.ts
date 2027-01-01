import { z } from "zod";
import type { ConnectedModel } from "#/domain/model-connection";
import {
	namesGrokModel,
	XAI_API_BASE_URL,
	xaiSubscriptionEnabled,
	xaiSubscriptionModels,
} from "#/domain/xai-subscription";
import { noteConnectStep } from "../adapters/connect-steps";
import { database } from "../adapters/database";
import { discoverConnectionModels } from "../adapters/model-catalog";
import { modelEndpointTransport } from "../adapters/model-endpoint";
import {
	addGrokAccount,
	extraAccountSeal,
} from "../adapters/subscription-accounts";
import { seal, unseal } from "./token-vault";
import {
	pollXaiDeviceCode,
	requestXaiDeviceCode,
	XAI_CODE_EXPIRED,
	XAI_POLL_SAFETY_MARGIN_MS,
	XAI_SLOW_DOWN_MS,
} from "./xai-device-flow";
import { saveXaiSubscription, xaiTokensJson } from "./xai-subscription";

/**
 * SuperGrok sign-in with xAI's device authorization grant, run by the web
 * server (no loopback, no VM): the user approves a code on xAI's page,
 * and the browser's polling advances the login until the tokens are sealed
 * into the user's SuperGrok model connection.
 */
export type XaiDeviceLogin =
	| { readonly status: "none" }
	| {
			readonly status: "pending";
			readonly userCode: string;
			/** Opens xAI's page; carries the code when xAI sends one. */
			readonly verificationUrl: string;
	  }
	| { readonly status: "connected" }
	| { readonly status: "failed"; readonly message: string };

const PURPOSE = "xai-device-login";

const pendingLogin = z.object({
	deviceCode: z.string().min(1),
	userCode: z.string().min(1),
	verificationUrl: z.string().url(),
	intervalMs: z.number().positive(),
	expiresAt: z.number(),
	nextPollAt: z.number(),
	/** Set when this sign-in adds another account (its name) instead of replacing the main one. */
	addAs: z.string().min(1).max(60).optional(),
});
type PendingLogin = z.infer<typeof pendingLogin>;

function disabled(): never {
	throw new Error("Grok sign-in is not available.");
}

function pendingView(login: PendingLogin): XaiDeviceLogin {
	return {
		status: "pending",
		userCode: login.userCode,
		verificationUrl: login.verificationUrl,
	};
}

async function openPending(sealed: string | null | undefined, userId: string) {
	if (!sealed) return null;
	try {
		const parsed = pendingLogin.safeParse(
			JSON.parse(await unseal(sealed, { purpose: PURPOSE, userId })),
		);
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

/** The pending sign-in, from the database only (no xAI request). */
export async function readXaiDeviceLogin(
	userId: string,
): Promise<XaiDeviceLogin> {
	if (!xaiSubscriptionEnabled()) return { status: "none" };
	const row = (
		await database().query<{ sealed_login: string }>(
			"select sealed_login from xai_device_login where user_id=$1",
			[userId],
		)
	).rows[0];
	const login = await openPending(row?.sealed_login, userId);
	return login && login.expiresAt > Date.now()
		? pendingView(login)
		: { status: "none" };
}

/** Starts a sign-in, or returns the one already waiting for approval. */
export async function startXaiDeviceLogin(
	userId: string,
	/** A name: sign in another xAI account next to the main one. */
	options: { addAs?: string } = {},
): Promise<XaiDeviceLogin> {
	if (!xaiSubscriptionEnabled()) disabled();
	const existing = await readXaiDeviceLogin(userId);
	if (existing.status === "pending") {
		// A waiting code is reused only when it has the same purpose.
		const waiting = await openPending(
			(
				await database().query<{ sealed_login: string }>(
					"select sealed_login from xai_device_login where user_id=$1",
					[userId],
				)
			).rows[0]?.sealed_login,
			userId,
		);
		if (waiting?.addAs === options.addAs) return existing;
	}
	const now = Date.now();
	const login: PendingLogin = {
		...(await requestXaiDeviceCode()),
		nextPollAt: now,
		...(options.addAs ? { addAs: options.addAs } : {}),
	};
	await database().query(
		`insert into xai_device_login(user_id,sealed_login) values($1,$2)
		 on conflict(user_id) do update set sealed_login=excluded.sealed_login,updated_at=now()`,
		[userId, await seal(JSON.stringify(login), { purpose: PURPOSE, userId })],
	);
	noteConnectStep(userId, "grok", "started");
	return pendingView(login);
}

/** xAI's model list for the new token; null when the token cannot read it. */
async function discoverModels(
	accessToken: string,
): Promise<ConnectedModel[] | null> {
	const transport = modelEndpointTransport(XAI_API_BASE_URL);
	try {
		return await discoverConnectionModels(
			{
				provider: "compatible",
				baseUrl: XAI_API_BASE_URL,
				apiKey: accessToken,
			},
			transport.fetch,
		);
	} catch {
		return null;
	} finally {
		await transport.close().catch(() => {});
	}
}

/**
 * Polls xAI once, at most at the interval it asked for. Holds the pending
 * row so concurrent tabs cannot redeem the same device code twice.
 */
export async function advanceXaiDeviceLogin(
	userId: string,
): Promise<XaiDeviceLogin> {
	if (!xaiSubscriptionEnabled()) disabled();
	const client = await database().connect();
	try {
		await client.query("begin");
		const row = (
			await client.query<{ sealed_login: string }>(
				"select sealed_login from xai_device_login where user_id=$1 for update",
				[userId],
			)
		).rows[0];
		const login = await openPending(row?.sealed_login, userId);
		const finish = async (result: XaiDeviceLogin) => {
			if (row)
				await client.query("delete from xai_device_login where user_id=$1", [
					userId,
				]);
			await client.query("commit");
			if (
				login &&
				(result.status === "connected" || result.status === "failed")
			)
				noteConnectStep(userId, "grok", result.status);
			return result;
		};
		const keep = async (next: PendingLogin) => {
			await client.query(
				"update xai_device_login set sealed_login=$2,updated_at=now() where user_id=$1",
				[
					userId,
					await seal(JSON.stringify(next), { purpose: PURPOSE, userId }),
				],
			);
			await client.query("commit");
			return pendingView(next);
		};
		if (!login) {
			const connected = (
				await client.query(
					"select 1 from model_connection where user_id=$1 and kind='xai-subscription' and status='ready'",
					[userId],
				)
			).rows.length;
			return await finish(
				connected ? { status: "connected" } : { status: "none" },
			);
		}
		const now = Date.now();
		if (login.expiresAt <= now)
			return await finish({
				status: "failed",
				message: XAI_CODE_EXPIRED,
			});
		if (now < login.nextPollAt) {
			await client.query("commit");
			return pendingView(login);
		}
		const poll = await pollXaiDeviceCode(login.deviceCode);
		if (poll.status === "waiting") {
			const intervalMs =
				login.intervalMs + (poll.slowDown ? XAI_SLOW_DOWN_MS : 0);
			return await keep({
				...login,
				intervalMs,
				nextPollAt: now + intervalMs + XAI_POLL_SAFETY_MARGIN_MS,
			});
		}
		if (poll.status === "failed") return await finish(poll);
		const { tokens } = poll;
		const discovered = await discoverModels(tokens.access_token);
		const models = xaiSubscriptionModels(discovered);
		if (login.addAs) {
			// Another account: the main sign-in is untouched and waits its turn.
			const added = await addGrokAccount(client, userId, {
				label: login.addAs,
				models: namesGrokModel(discovered) ? discovered : null,
				sealedAuth: (accountId, slotRowId) =>
					extraAccountSeal(
						userId,
						accountId,
						xaiTokensJson(userId, slotRowId, tokens),
					),
			});
			if (added === "added") return await finish({ status: "connected" });
			if (added === "full")
				return await finish({
					status: "failed",
					message: "You can connect up to 5 Grok accounts.",
				});
			// No main sign-in yet: this one becomes it.
		}
		await saveXaiSubscription(client, userId, tokens, models);
		return await finish({ status: "connected" });
	} catch (cause) {
		await client.query("rollback").catch(() => undefined);
		throw cause;
	} finally {
		client.release();
	}
}
