import { Effect } from "effect";
import { agentSessionMetadataForOwner } from "../adapters/agent-sessions";
import { readDeviceStartTurn } from "../adapters/api-turns";
import { withCallerDevice } from "../adapters/caller-device";
import { isCanaryChat } from "../adapters/canary-chat";
import { withDeviceStart } from "../adapters/device-start-scope";
import { chatPlacement } from "../adapters/local-devices";
import { consumeUserAction } from "../adapters/user-action-rate";
import type { DeviceStartPorts } from "./device-send-start";
import { saveSecretsPastedInMessage } from "./project-secrets";
import { sendComposerMessage } from "./queued-user-messages";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * The registration's real ports: the database reads and the web's own send.
 * The send is `sendComposerMessage` exactly as the web page's send runs it
 * (same secret redaction, rate limit and canary rule), as a request that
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
		send: async ({ userId, deviceId, projectId, request, start }) => {
			const text = await saveSecretsPastedInMessage({
				userId,
				projectId,
				text: request.text,
			});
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
