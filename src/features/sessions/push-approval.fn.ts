import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import type { PushCardState } from "#/domain/push-approval";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";
import {
	cancelPushApproval,
	claimLocalPush,
	pushApprovalCardStatus,
	pushApprovedChange,
	settleLocalPush,
} from "#/server/services/push-approval";

const cardInput = (data: unknown) =>
	z
		.object({
			sessionId: z.uuid(),
			itemId: z.string().min(1).max(300),
		})
		.strict()
		.parse(data);

async function cardUser() {
	const request = getRequest();
	requireSameOrigin(request);
	return requireUser(request.headers);
}

/**
 * "Always allow": the chat's project (the user's own: the setting refuses any
 * other) stops asking before a push to its default branch. Bookkeeping after
 * the push went: a refusal never fails the push.
 */
async function allowDefaultBranchPushFor(userId: string, sessionId: string) {
	try {
		const [{ agentSessionMetadataForOwner }, { setDefaultBranchPushSetting }] =
			await Promise.all([
				import("#/server/adapters/agent-sessions"),
				import("#/server/adapters/default-branch-push"),
			]);
		const chat = await agentSessionMetadataForOwner(userId, sessionId);
		if (chat?.projectId)
			await setDefaultBranchPushSetting(userId, chat.projectId, true);
	} catch (error) {
		console.warn(
			"The project was not set to allow pushes to its default branch.",
			{
				error: error instanceof Error ? error.message : "unknown",
			},
		);
	}
}

async function wakeChat(
	userId: string,
	card: { sessionId: string; itemId: string },
	detail: string,
) {
	const [{ Effect }, { FreestyleWorkspaceMachinesLive }, capabilities, wake] =
		await Promise.all([
			import("effect"),
			import("#/server/adapters/freestyle/live"),
			import("#/server/services/capabilities"),
			import("#/server/services/push-approval-wake"),
		]);
	const machines = await Effect.runPromise(
		Effect.provide(
			capabilities.WorkspaceMachineService,
			FreestyleWorkspaceMachinesLive,
		),
	);
	await wake.wakeChatAfterPush(machines, {
		userId,
		sessionId: card.sessionId,
		cardId: card.itemId,
		detail,
	});
}

/** A push card's state when shown: pending, or its answer (expired and outdated cards are settled here). */
export const pushApprovalStatusFn = createServerFn({ method: "POST" })
	.validator(cardInput)
	.handler(async ({ data }): Promise<PushCardState> => {
		const user = await cardUser();
		return pushApprovalCardStatus({ userId: user.id, ...data });
	});

/** Push: the server pushes the approved commit, then tells the chat so its agent carries on. */
export const pushApprovedChangeFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				sessionId: z.uuid(),
				itemId: z.string().min(1).max(300),
				/** Approve, and let this project's agents push to the default branch without asking again. */
				always: z.boolean().optional(),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }): Promise<PushCardState> => {
		const user = await cardUser();
		const { always, ...card } = data;
		const state = await pushApprovedChange({ userId: user.id, ...card });
		if (state.answer === "pushed" && always)
			await allowDefaultBranchPushFor(user.id, card.sessionId);
		if (state.answer === "pushed")
			// Bookkeeping: a chat that cannot be woken never fails the push.
			await wakeChat(user.id, data, state.detail).catch((error: unknown) =>
				console.warn("The chat was not woken after its push.", {
					error: error instanceof Error ? error.message : "unknown",
				}),
			);
		return state;
	});

/** Cancel: nothing is pushed and no turn starts. */
export const cancelPushApprovalFn = createServerFn({ method: "POST" })
	.validator(cardInput)
	.handler(async ({ data }): Promise<PushCardState> => {
		const user = await cardUser();
		return cancelPushApproval({ userId: user.id, ...data });
	});

/** A local chat's Push, step 1: claims it for the computer the chat runs on. */
export const claimLocalPushFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				sessionId: z.uuid(),
				itemId: z.string().min(1).max(300),
				deviceId: z.uuid(),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		const user = await cardUser();
		return claimLocalPush({ userId: user.id, ...data });
	});

/** A local chat's Push, step 2: what the desktop app's push did. */
export const settleLocalPushFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				sessionId: z.uuid(),
				itemId: z.string().min(1).max(300),
				answer: z.enum(["pushed", "outdated", "failed"]),
				detail: z.string().max(300),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }): Promise<PushCardState> => {
		const user = await cardUser();
		return settleLocalPush({ userId: user.id, ...data });
	});
