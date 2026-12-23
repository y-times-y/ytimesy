import { Effect } from "effect";
import { localFirstEnabledFor } from "#/domain/turn-executor";
import { agentSessionMetadataForOwner } from "../adapters/agent-sessions";
import { readDeviceStartTurn } from "../adapters/api-turns";
import { withCallerDevice } from "../adapters/caller-device";
import { isCanaryChat } from "../adapters/canary-chat";
import {
	openContentFreeChat,
	registerContentFreeTurn,
} from "../adapters/content-free-turns";
import { withDeviceStart } from "../adapters/device-start-scope";
import { chatPlacement } from "../adapters/local-devices";
import { consumeUserAction } from "../adapters/user-action-rate";
import { workspaceForProject } from "../adapters/workspaces";
import type { DeviceStartPorts } from "./device-send-start";
import { sendComposerMessage } from "./queued-user-messages";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * The registration's real ports: the database reads and the web's own send.
 * The send is `sendComposerMessage` exactly as the web page's send runs it
 * (same rate limit and canary rule), as a request that
 * proves it comes from this computer (`withCallerDevice`) so the "other
 * devices may start chats here" setting does not apply to the computer's own
 * chat, inside `withDeviceStart` so the turn is the one the computer named.
 */
export function liveDeviceStartPorts(
	machines: () => WorkspaceMachines,
): DeviceStartPorts {
	return {
		readTurn: (userId, turnId) => readDeviceStartTurn(userId, turnId),
		chat: async (userId, chatId) => {
			const [meta, place] = await Promise.all([
				agentSessionMetadataForOwner(userId, chatId),
				chatPlacement(userId, chatId),
			]);
			if (!meta || !place) return null;
			return {
				projectId: meta.projectId,
				place: place.place,
				deviceId: place.place === "device" ? place.deviceId : null,
				canary: await isCanaryChat(userId, chatId),
			};
		},
		rate: (userId) => consumeUserAction(userId, "chat-send"),
		contentFree: {
			enabled: (userId) => localFirstEnabledFor(userId),
			openChat: async ({ userId, deviceId, projectId, chatId, folderId }) => {
				const workspace = await workspaceForProject(userId, projectId);
				if (!workspace) throw new Error("That project is not available.");
				await openContentFreeChat({
					userId,
					projectId,
					workspaceId: workspace.id,
					deviceId,
					folderId,
					chatId,
				});
			},
			register: ({ userId, deviceId, request }) =>
				registerContentFreeTurn({
					userId,
					deviceId,
					chatId: request.chatId,
					turnId: request.turnId,
					leaseId: request.leaseId,
					routeId: request.modelId,
					messageId: request.messageId,
					...(request.variant ? { variant: request.variant } : {}),
					...(request.newChat
						? { placeFolderId: request.newChat.folderId }
						: {}),
				}),
		},
		send: async ({ userId, deviceId, projectId, request, start }) => {
			// A key typed in the message is the person's own call: stored as typed, not
			// saved as a project secret for a chat that runs on a computer.
			const text = request.text ?? "";
			await withCallerDevice(deviceId, () =>
				withDeviceStart(start, () =>
					Effect.runPromise(
						sendComposerMessage(
							machines(),
							{
								userId,
								projectId,
								harnessId: "api",
								sessionId: request.chatId,
							},
							{
								text,
								// The computer started the turn and holds the mark; the
								// registration does not say who wrote it.
								sentBy: undefined,
								modelId: request.modelId,
								...(request.variant ? { variant: request.variant } : {}),
								speed: "standard",
								alternateContext: false,
								idempotencyKey: request.messageId,
							},
						),
					),
				),
			);
		},
	};
}
