import {
	CHATS_CLOSED_REFUSAL,
	chatsClosedToCaller,
	REMOTE_STARTS_REFUSAL,
	remoteStartAllowed,
} from "#/domain/remote-starts";
import { callerDeviceId } from "./caller-device";
import {
	chatComputerClosed,
	chatIsExistingOnDevice,
	chatPlacement,
	deviceRemoteAccess,
} from "./local-devices";

function refuseIfClosed(
	deviceId: string,
	remoteReads: boolean,
	callerDeviceId: string | null,
) {
	if (chatsClosedToCaller({ deviceId, remoteReads, callerDeviceId }))
		throw new Error(CHATS_CLOSED_REFUSAL);
}

/**
 * Stop, and the presses on a waiting message (Edit, Send now, Remove), from a
 * request: refused when the chat's computer closed its chats to other devices
 * ("Let my other devices use chats here" is off) and the request is not from
 * that computer. The cloud's own work passes without a read.
 */
export async function assertChatOpenToCaller(
	userId: string,
	sessionId: string,
) {
	const caller = await callerDeviceId(userId);
	if (caller === undefined) return;
	const closed = await chatComputerClosed(userId, sessionId);
	if (closed) refuseIfClosed(closed, false, caller);
}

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
	const access = await deviceRemoteAccess(userId, deviceId);
	if (!access) return;
	refuseIfClosed(deviceId, access.reads, caller);
	if (
		!remoteStartAllowed({
			deviceId,
			remoteStarts: access.starts,
			callerDeviceId: caller,
		})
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
	const access = await deviceRemoteAccess(userId, place.deviceId);
	if (!access) return;
	refuseIfClosed(place.deviceId, access.reads, caller);
	const facts = {
		deviceId: place.deviceId,
		remoteStarts: access.starts,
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
