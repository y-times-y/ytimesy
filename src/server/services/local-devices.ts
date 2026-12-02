import { COMPUTER_TURNED_OFF, COMPUTER_UNKNOWN } from "#/domain/auto-pair";
import { localChatBranch } from "#/domain/local-route";
import { REMOTE_STARTS_REFUSAL } from "#/domain/remote-starts";
import {
	issueDeviceIdentity,
	verifyDeviceIdentity,
} from "#/domain/turn-box-grant";
import { localDevicesEnabledFor } from "#/domain/turn-executor";
import { callerDeviceId } from "../adapters/caller-device";
import {
	archiveComputerYSquared,
	chatPlacement,
	createLocalDevice,
	defaultYSquaredComputer,
	deviceSeenRecently,
	LocalDeviceLimit,
	listLocalDevices,
	localDeviceActive,
	localDeviceRevoked,
	MoveToDeviceRefused,
	moveChatToDevice,
	placeChatInCloud,
	placeYSquaredOnComputer,
	revokeLocalDevice,
	setDeviceRemoteStarts,
	YSquaredPlaceRefused,
} from "../adapters/local-devices";
import { assertRemotePlacementAllowed } from "../adapters/remote-start-check";

/**
 * A user's computers running local chats (docs/local-execution.md): pairing
 * the signed-in desktop app, renewing its identity, listing and removing
 * computers, moving a chat to the cloud. The identity is signed with the
 * edge's box key; the edge checks it and the device row on every claim.
 */

export class LocalDevicesUnavailable extends Error {
	constructor(message: string) {
		super(message);
		this.name = "LocalDevicesUnavailable";
	}
}

function signingKeys(env: NodeJS.ProcessEnv = process.env) {
	const privateKey = env.TURN_BOX_EDGE_PRIVATE_KEY?.trim();
	const publicKey = env.TURN_BOX_EDGE_PUBLIC_KEY?.trim();
	if (!privateKey || !publicKey)
		throw new LocalDevicesUnavailable(
			"Local chats are not set up on this server yet.",
		);
	return { privateKey, publicKey };
}

/**
 * Where the desktop app reaches the edge's box API: YTIMESY_DEVICE_EDGE_URL,
 * else `edge.<app host>` for the production app (wrangler.edge-executor.jsonc).
 */
export function deviceEdgeUrl(env: NodeJS.ProcessEnv = process.env) {
	const configured = env.YTIMESY_DEVICE_EDGE_URL?.trim();
	if (configured) return new URL(configured).origin;
	const app = env.APP_URL?.trim();
	if (app) {
		const host = new URL(app).hostname;
		if (host === "ytimesy.com") return "https://edge.ytimesy.com";
	}
	throw new LocalDevicesUnavailable(
		"Local chats are not set up on this server yet.",
	);
}

function assertEnabled(userId: string) {
	if (!localDevicesEnabledFor(userId))
		throw new LocalDevicesUnavailable(
			"Local chats are not enabled for your account yet.",
		);
}

export async function pairLocalDevice(
	userId: string,
	input: {
		readonly name: string;
		readonly platform?: string;
		readonly version?: string;
	},
) {
	assertEnabled(userId);
	const keys = signingKeys();
	const edgeUrl = deviceEdgeUrl();
	const deviceId = await createLocalDevice({ userId, ...input }).catch(
		(error: unknown) => {
			if (error instanceof LocalDeviceLimit)
				throw new LocalDevicesUnavailable(error.message);
			throw error;
		},
	);
	const identity = await issueDeviceIdentity(keys.privateKey, {
		userId,
		deviceId,
	});
	const verified = await verifyDeviceIdentity(keys.publicKey, identity);
	return {
		deviceId,
		identity,
		edgeUrl,
		expiresAt: verified?.expiresAt ?? Date.now(),
	};
}

/** A fresh identity for a paired device that is still the user's (the app renews it). */
export async function renewLocalDevice(userId: string, deviceId: string) {
	assertEnabled(userId);
	const keys = signingKeys();
	if (!(await localDeviceActive(userId, deviceId))) {
		// A computer its owner turned off or removed is never brought back
		// silently: the app shows this and waits for Settings.
		if (await localDeviceRevoked(userId, deviceId))
			throw new LocalDevicesUnavailable(COMPUTER_TURNED_OFF);
		throw new LocalDevicesUnavailable(COMPUTER_UNKNOWN);
	}
	const identity = await issueDeviceIdentity(keys.privateKey, {
		userId,
		deviceId,
	});
	const verified = await verifyDeviceIdentity(keys.publicKey, identity);
	return {
		deviceId,
		identity,
		edgeUrl: deviceEdgeUrl(),
		expiresAt: verified?.expiresAt ?? Date.now(),
	};
}

export async function localDevicesView(userId: string, now = Date.now()) {
	if (!localDevicesEnabledFor(userId))
		return { enabled: false as const, devices: [] };
	const devices = await listLocalDevices(userId);
	return {
		enabled: true as const,
		devices: devices.map((device) => ({
			id: device.id,
			name: device.name,
			platform: device.platform,
			online: deviceSeenRecently(device.last_seen_at, now),
			running: device.running,
			/** What it offers (ids and folder paths); null until its app reports. */
			capabilities: device.capabilities,
			/** "Let my other devices start chats here" (off by default). */
			remoteStarts: device.remote_starts,
		})),
	};
}

/**
 * Turns "Let my other devices start chats here" on or off. Turning it ON is
 * accepted only from the desktop app on that same computer (its device
 * identity on the request): a browser, a phone or another computer cannot
 * grant itself the right to run code there. Turning it OFF works from anywhere.
 */
export async function setRemoteStarts(
	userId: string,
	deviceId: string,
	allowed: boolean,
) {
	assertEnabled(userId);
	if (allowed) {
		const caller = await callerDeviceId(userId);
		if (caller !== deviceId)
			throw new LocalDevicesUnavailable(
				"Turn this on in ytimesy on that computer.",
			);
	}
	return setDeviceRemoteStarts(userId, deviceId, allowed);
}

export function removeLocalDevice(userId: string, deviceId: string) {
	return revokeLocalDevice(userId, deviceId);
}

/**
 * Moves a local chat to the cloud: its next turn runs on a VM. The desktop
 * app pushed the chat's branch first (with the user's git), so the VM checks
 * out the same work.
 */
export async function moveChatToCloud(
	userId: string,
	sessionId: string,
	/** What the app pushed; only the chat's own branch is accepted. */
	branch?: string,
) {
	const placement = await chatPlacement(userId, sessionId);
	if (!placement) throw new Error("Session is not available.");
	if (placement.place === "cloud") return { moved: false as const };
	if (branch !== undefined && branch !== localChatBranch(sessionId))
		throw new Error("That is not this chat's branch.");
	if (!(await placeChatInCloud(userId, sessionId, branch)))
		throw new Error("Stop the running turn before moving the chat.");
	return { moved: true as const };
}

/**
 * Moves a cloud chat to one of the user's computers (docs/local-execution.md,
 * "Move to this computer"). Refusals come back as messages the person can act
 * on: a turn is running, the work is not pushed, the computer is offline or
 * has no folder for the project.
 */
export async function moveChatToComputer(
	userId: string,
	sessionId: string,
	input: {
		readonly deviceId: string;
		readonly folder: string;
		/** The app on that computer already made the chat's worktree. */
		readonly adopted?: boolean;
	},
) {
	assertEnabled(userId);
	// A move from another device makes this computer run the chat (remote-starts.ts).
	await assertRemotePlacementAllowed(userId, input.deviceId).catch(
		(error: unknown) => {
			throw new LocalDevicesUnavailable(
				error instanceof Error ? error.message : REMOTE_STARTS_REFUSAL,
			);
		},
	);
	try {
		return await moveChatToDevice({ userId, sessionId, ...input });
	} catch (error) {
		if (error instanceof MoveToDeviceRefused)
			throw new LocalDevicesUnavailable(error.message);
		throw error;
	}
}

export { chatPlacement };

/**
 * A project's Y² (the Super agent) moves to one of the person's computers, in
 * a folder there, on one of its models (docs/local-execution.md, "Y² and
 * local chats"). Refusals come back as messages the person can act on.
 */
export async function moveYSquaredToComputer(
	userId: string,
	projectId: string,
	input: {
		readonly deviceId: string;
		readonly folder: string;
		readonly modelId: string;
	},
) {
	assertEnabled(userId);
	// Placing the Super agent from another device is a remote start too.
	await assertRemotePlacementAllowed(userId, input.deviceId).catch(
		(error: unknown) => {
			throw new LocalDevicesUnavailable(
				error instanceof Error ? error.message : REMOTE_STARTS_REFUSAL,
			);
		},
	);
	try {
		return {
			id: await placeYSquaredOnComputer({ userId, projectId, ...input }),
		};
	} catch (error) {
		// The adapter's checks (offline, folder, model) are written for the person.
		if (error instanceof Error)
			throw new LocalDevicesUnavailable(error.message);
		throw error;
	}
}

/**
 * Y² goes back to the cloud as a fresh chat: its history holds the computer's
 * work, which a cloud model must never read, so that chat is archived and
 * `ensure` makes the project's new one. `ensure` is the project's own
 * "make the Super agent chat" (ensureYSquaredChat).
 */
export async function moveYSquaredToCloud(
	userId: string,
	projectId: string,
	ensure: (userId: string, projectId: string) => Promise<string | null>,
) {
	assertEnabled(userId);
	try {
		if (!(await archiveComputerYSquared(userId, projectId)))
			return { moved: false as const, id: null };
	} catch (error) {
		if (error instanceof YSquaredPlaceRefused)
			throw new LocalDevicesUnavailable(error.message);
		throw error;
	}
	return { moved: true as const, id: await ensure(userId, projectId) };
}

/** The computer Y² would run on by default for this project (null: none). */
export function ySquaredDefaultComputer(userId: string, projectId: string) {
	return defaultYSquaredComputer(userId, projectId);
}
