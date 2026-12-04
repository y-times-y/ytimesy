import {
	REMOTE_STARTS_REFUSAL,
	remoteStartAllowed,
} from "#/domain/remote-starts";
import { callerDeviceId } from "./caller-device";
import {
	chatIsExistingOnDevice,
	chatPlacement,
	deviceRemoteStarts,
} from "./local-devices";

/**
 * Moving a chat (or the Super agent) to a computer from a request is a remote
 * start too: it makes that computer run the chat's next turns. Work with no
 * request passes.
 */
export async function assertRemotePlacementAllowed(
	userId: string,
	deviceId: string,
) {
	const caller = await callerDeviceId(userId);
	if (caller === undefined) return;
	const remoteStarts = await deviceRemoteStarts(userId, deviceId);
	if (
		remoteStarts !== null &&
		!remoteStartAllowed({ deviceId, remoteStarts, callerDeviceId: caller })
	)
		throw new Error(REMOTE_STARTS_REFUSAL);
}

/**
 * A request that queues a message in a chat on a computer (the composer's
 * send while a turn runs) is a remote start like a new turn is: it is
 * checked when it arrives, because its delivery later is not a request
 * (remote-starts.ts). Chats in the cloud and work with no request pass.
 */
export async function assertRemoteStartForChat(
	userId: string,
	sessionId: string,
) {
	const caller = await callerDeviceId(userId);
	if (caller === undefined) return;
	const place = await chatPlacement(userId, sessionId);
	if (place?.place !== "device" || !place.deviceId) return;
	const remoteStarts = await deviceRemoteStarts(userId, place.deviceId);
	if (remoteStarts === null) return;
	const facts = {
		deviceId: place.deviceId,
		remoteStarts,
		callerDeviceId: caller,
	};
	if (remoteStartAllowed(facts)) return;
	// Only a refusal pays for the row check: a follow-up into an existing chat
	// on this computer is allowed while the setting is off.
	if (
		!remoteStartAllowed({
			...facts,
			existingChat: await chatIsExistingOnDevice(
				userId,
				sessionId,
				place.deviceId,
			),
		})
	)
		throw new Error(REMOTE_STARTS_REFUSAL);
}
