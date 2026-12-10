import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { referralLink } from "#/domain/referral";
import { UserActionRateLimited } from "#/domain/user-action-rate";
import {
	dismissReferralPrompt,
	recordReferralPromptShown,
	referralCounts,
	referralSummary,
	setReferralEnabled,
	spendMyReferralReset,
} from "#/server/adapters/referral";
import { consumeUserAction } from "#/server/adapters/user-action-rate";
import { readSession, requireUser } from "#/server/auth/auth";
import { requireInfrastructureAdmin } from "#/server/auth/infrastructure-admin";
import { serverConfig } from "#/server/config";
import { requireSameOrigin } from "#/server/http";

async function requireAdmin() {
	const session = await readSession(getRequest().headers);
	if (!session)
		throw new Response("Sign in to manage referral.", { status: 401 });
	requireInfrastructureAdmin(session.user.id);
}

/** The account's referral code, link and counts. Where referral is off: `enabled` false. */
export const referralFn = createServerFn({ method: "GET" }).handler(
	async () => {
		const request = getRequest();
		const user = await requireUser(request.headers);
		const summary = await referralSummary(user.id);
		return {
			...summary,
			link: referralLink(new URL(serverConfig().APP_URL).origin, summary.code),
		};
	},
);

/** Bookkeeping about an invitation: a failure here never blocks the person. */
export const referralPromptShownFn = createServerFn({ method: "POST" })
	.validator(
		z.object({
			kind: z.enum(["warmup", "near_limit"]),
			windowKey: z.string().max(80).nullable(),
		}),
	)
	.handler(async ({ data }) => {
		const user = await requireUser(getRequest().headers);
		await recordReferralPromptShown(user.id, data.kind, data.windowKey);
	});

export const referralPromptDismissedFn = createServerFn({
	method: "POST",
}).handler(async () => {
	const user = await requireUser(getRequest().headers);
	await dismissReferralPrompt(user.id);
});

export const referralCountsFn = createServerFn({ method: "GET" }).handler(
	async () => {
		await requireAdmin();
		return referralCounts();
	},
);

export const setReferralEnabledFn = createServerFn({ method: "POST" })
	.validator(z.object({ enabled: z.boolean() }))
	.handler(async ({ data }) => {
		await requireAdmin();
		await setReferralEnabled(data.enabled);
		return referralCounts();
	});

/** "Use reset now": the person's own click spends one banked reset while a window is full. */
export const spendReferralResetFn = createServerFn({ method: "POST" })
	// An empty object, so the call has the JSON body requireSameOrigin needs.
	.validator((data: unknown) => z.object({}).strict().parse(data))
	.handler(async () => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		try {
			await consumeUserAction(user.id, "referral-reset");
		} catch (error) {
			if (error instanceof UserActionRateLimited)
				throw new Error(error.message);
			throw error;
		}
		return spendMyReferralReset(user.id);
	});
