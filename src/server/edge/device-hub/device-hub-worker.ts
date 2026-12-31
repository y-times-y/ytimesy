import {
	localFirstEnabledFor,
	localOnlyEnabledFor,
} from "../../../domain/turn-executor";
import { hubTopic, userHubEnabledFor } from "../../../domain/user-hub";
import { withDatabaseScope } from "../../adapters/database-scope";
import { ackInbox, listInbox } from "../../adapters/local-chat-inbox";
import {
	localDeviceActive,
	markDeviceOffline,
	touchLocalDevice,
} from "../../adapters/local-devices";
import { tellPhonesOfComputerThread } from "../../adapters/phone-notifications";
import { noteHubSignals } from "../../adapters/user-hub-store";
import type { EdgeExecutorEnvironment } from "../environment";
import { turnBoxEdgeConfig } from "../turn-box-routes";
import { DeviceHubObject, type DeviceHubOps } from "./device-hub-object";
import { routeDeviceHub } from "./device-hub-routes";

/**
 * The DeviceHub in the edge executor (device-hub-object.ts is the object; this
 * file gives it the database and the Worker its front). Presence is written
 * through Hyperdrive like every other edge write.
 */
function databaseHubOps(env: EdgeExecutorEnvironment): DeviceHubOps {
	const scope = <T>(run: () => Promise<T>) =>
		withDatabaseScope(env.HYPERDRIVE.connectionString, run, null);
	return {
		present: (userId, deviceId, input) =>
			scope(() =>
				touchLocalDevice(userId, deviceId, {
					running: input.running,
					...(input.name ? { name: input.name } : {}),
					...(input.platform ? { platform: input.platform } : {}),
					...(input.version ? { version: input.version } : {}),
					...(input.capabilities
						? { capabilities: input.capabilities as never }
						: {}),
					...(input.publicKey ? { publicKey: input.publicKey } : {}),
					viaHub: true,
				}),
			),
		offline: (userId, deviceId) =>
			scope(() => markDeviceOffline(userId, deviceId)),
		changed: async (userId, chatId) => {
			if (!userHubEnabledFor(process.env.YTIMESY_USER_HUB_USERS, userId))
				return;
			await scope(() => noteHubSignals(userId, [hubTopic.local(chatId)]));
		},
		ended: (userId, deviceId, chatId, end) =>
			scope(() =>
				tellPhonesOfComputerThread({ userId, deviceId, chatId, end }),
			),
	};
}

export class DeviceHub extends DeviceHubObject<EdgeExecutorEnvironment> {
	protected ops() {
		return databaseHubOps(this.env);
	}
}

/** The edge Worker's route for the hub's paths (connect, key, inbox, and the web Worker's signed calls). */
export function routeDeviceHubWorker(
	request: Request,
	env: EdgeExecutorEnvironment,
): Promise<Response> | Response {
	const config = turnBoxEdgeConfig(env as unknown as Record<string, unknown>);
	if (config.status !== 200)
		return new Response(null, { status: config.status });
	const scope = <T>(run: () => Promise<T>) =>
		withDatabaseScope(env.HYPERDRIVE.connectionString, run, null);
	return routeDeviceHub(request, {
		hub: (deviceId) => env.DEVICE_HUBS.getByName(deviceId),
		publicKey: config.publicKey,
		deliverySecret: process.env.YTIMESY_REALTIME_SECRET,
		deviceUsers: config.deviceUsers,
		localFirst: (userId) => localFirstEnabledFor(userId),
		localOnly: (userId) => localOnlyEnabledFor(userId),
		ops: {
			deviceActive: (userId, deviceId) =>
				scope(() => localDeviceActive(userId, deviceId)),
			inboxList: (userId, deviceId) => scope(() => listInbox(userId, deviceId)),
			inboxAck: (userId, deviceId, ids) =>
				scope(() => ackInbox(userId, deviceId, ids)),
		},
	});
}
