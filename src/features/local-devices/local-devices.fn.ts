import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";
import {
	chatPlacement,
	LocalDevicesUnavailable,
	localDevicesView,
	moveChatToCloud,
	moveChatToComputer,
	moveYSquaredToCloud,
	moveYSquaredToComputer,
	pairLocalDevice,
	removeLocalDevice,
	renewLocalDevice,
	setRemoteStarts,
	ySquaredDefaultComputer,
} from "#/server/services/local-devices";

/** The page's message for a refusal the person can act on; the rest stays generic. */
function readable(error: unknown): never {
	if (error instanceof LocalDevicesUnavailable) throw new Error(error.message);
	throw error;
}

/**
 * The desktop app pairs this computer for local chats (docs/local-execution.md).
 * Called by the signed-in page in the app; the identity goes straight to the
 * app's keychain through the desktop bridge and is never shown.
 */
export const pairLocalDeviceFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				name: z.string().trim().min(1).max(120),
				platform: z.string().max(32).optional(),
				version: z.string().max(64).optional(),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		return pairLocalDevice(user.id, data).catch(readable);
	});

/** A new identity for a paired computer, before the old one expires. */
export const renewLocalDeviceFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z.object({ deviceId: z.uuid() }).strict().parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		return renewLocalDevice(user.id, data.deviceId).catch(readable);
	});

/** Settings › This computer: whether local chats are on, and the paired computers. */
export const localDevicesFn = createServerFn({ method: "GET" }).handler(
	async () => {
		const user = await requireUser(getRequest().headers);
		return localDevicesView(user.id);
	},
);

export const removeLocalDeviceFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z.object({ deviceId: z.uuid() }).strict().parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		return { removed: await removeLocalDevice(user.id, data.deviceId) };
	});

/**
 * "Let my other devices start chats here". Turning it on works only from the
 * desktop app on that computer (the server checks its device identity).
 */
export const setRemoteStartsFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z.object({ deviceId: z.uuid(), allowed: z.boolean() }).strict().parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		return {
			updated: await setRemoteStarts(
				user.id,
				data.deviceId,
				data.allowed,
			).catch(readable),
		};
	});

/** Where a chat runs: the cloud, or a computer and a folder on it. */
export const chatPlacementFn = createServerFn({ method: "GET" })
	.validator((data: unknown) =>
		z.object({ sessionId: z.uuid() }).strict().parse(data),
	)
	.handler(async ({ data }) => {
		const user = await requireUser(getRequest().headers);
		return (
			(await chatPlacement(user.id, data.sessionId)) ?? {
				place: "cloud" as const,
			}
		);
	});

/** A local chat continues in the cloud (its branch was pushed by the app first). */
export const moveChatToCloudFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				sessionId: z.uuid(),
				branch: z.string().min(1).max(200).optional(),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		return moveChatToCloud(user.id, data.sessionId, data.branch);
	});

/**
 * A cloud chat continues on one of the user's computers, in a folder of the
 * chat's repository. The computer fetches the chat's branch and makes its
 * worktree (the app first, here, or its runner before the first turn).
 */
export const moveChatToComputerFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				sessionId: z.uuid(),
				deviceId: z.uuid(),
				folder: z.string().min(1).max(1024),
				adopted: z.boolean().optional(),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		const { sessionId, ...rest } = data;
		return moveChatToComputer(user.id, sessionId, rest).catch(readable);
	});

/**
 * The project's Super agent (Y²) runs on one of the user's computers, on one
 * of its models. Its wakes then become turns for that computer.
 */
export const moveYSquaredToComputerFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				projectId: z.string().min(1).max(64),
				deviceId: z.uuid(),
				folder: z.string().min(1).max(1024),
				modelId: z.string().min(1).max(512),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		const { projectId, ...rest } = data;
		return moveYSquaredToComputer(user.id, projectId, rest).catch(readable);
	});

/** Y² goes back to the cloud as a fresh chat; its old chat stays in Archived. */
export const moveYSquaredToCloudFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({ projectId: z.string().min(1).max(64) })
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		const { ensureYSquaredChat } = await import("#/server/adapters/y-mode");
		return moveYSquaredToCloud(
			user.id,
			data.projectId,
			ensureYSquaredChat,
		).catch(readable);
	});

/** The computer the person last used for a chat of this project, if online: Y²'s default place. */
export const ySquaredDefaultComputerFn = createServerFn({ method: "GET" })
	.validator((data: unknown) =>
		z
			.object({ projectId: z.string().min(1).max(64) })
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		const user = await requireUser(getRequest().headers);
		return ySquaredDefaultComputer(user.id, data.projectId);
	});
