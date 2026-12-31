import {
	type ComputerThreadEnd,
	computerThreadEnd,
} from "../../../domain/computer-thread-end";
import { hubTopic, userHubEnabledFor } from "../../../domain/user-hub";
import type { HubOpsOverride } from "./test-harness";

/**
 * The DeviceHub's database calls for the development hub that
 * scripts/desktop-dev.ts runs under `wrangler dev --local` (the Worker is
 * test-worker.ts: the real Durable Object and routes; its ops come here as
 * HTTP). Each op does what databaseHubOps in device-hub-worker.ts does in
 * the edge Worker, against this process's database.
 */
export type DevHubAdapters = {
	deviceActive(userId: string, deviceId: string): Promise<boolean>;
	touch(
		userId: string,
		deviceId: string,
		input: Record<string, unknown>,
	): Promise<boolean>;
	offline(userId: string, deviceId: string): Promise<unknown>;
	changed(userId: string, chatId: string): Promise<unknown>;
	ended(ended: {
		userId: string;
		deviceId: string;
		chatId: string;
		end: ComputerThreadEnd;
	}): Promise<unknown>;
	inboxList(userId: string, deviceId: string): Promise<unknown[]>;
	inboxAck(userId: string, deviceId: string, ids: string[]): Promise<number>;
	userHubUsers(): string | undefined;
};

async function databaseAdapters(): Promise<DevHubAdapters> {
	const devices = await import("../../adapters/local-devices");
	const inbox = await import("../../adapters/local-chat-inbox");
	const hub = await import("../../adapters/user-hub-store");
	const phones = await import("../../adapters/phone-notifications");
	return {
		deviceActive: devices.localDeviceActive,
		touch: (userId, deviceId, input) =>
			devices.touchLocalDevice(userId, deviceId, input as never),
		offline: devices.markDeviceOffline,
		changed: (userId, chatId) =>
			hub.noteHubSignals(userId, [hubTopic.local(chatId)]),
		ended: phones.tellPhonesOfComputerThread,
		inboxList: inbox.listInbox,
		inboxAck: inbox.ackInbox,
		userHubUsers: () => process.env.YTIMESY_USER_HUB_USERS,
	};
}

export function developmentHubOps(adapters?: DevHubAdapters): HubOpsOverride {
	let loaded = adapters;
	return async (op, input) => {
		loaded ??= await databaseAdapters();
		const a = loaded;
		const userId = String(input.userId);
		const deviceId = String(input.deviceId);
		if (op === "active")
			return { active: await a.deviceActive(userId, deviceId) };
		if (op === "present") {
			const i = input as {
				running: number;
				name?: string;
				platform?: string;
				version?: string;
				capabilities?: unknown;
				publicKey?: string;
			};
			return {
				active: await a.touch(userId, deviceId, {
					running: i.running,
					...(i.name ? { name: i.name } : {}),
					...(i.platform ? { platform: i.platform } : {}),
					...(i.version ? { version: i.version } : {}),
					...(i.capabilities ? { capabilities: i.capabilities } : {}),
					...(i.publicKey ? { publicKey: i.publicKey } : {}),
					viaHub: true,
				}),
			};
		}
		if (op === "offline") {
			await a.offline(userId, deviceId);
			return {};
		}
		if (op === "changed") {
			if (userHubEnabledFor(a.userHubUsers(), userId))
				await a.changed(userId, String(input.chatId));
			return {};
		}
		if (op === "ended") {
			await a.ended({
				userId,
				deviceId,
				chatId: String(input.chatId),
				end: computerThreadEnd.parse(input.end),
			});
			return {};
		}
		if (op === "inbox-list")
			return { rows: await a.inboxList(userId, deviceId) };
		if (op === "inbox-ack")
			return { n: await a.inboxAck(userId, deviceId, input.ids as string[]) };
		return undefined;
	};
}

/** Logs a line when it differs from the last one for its key (a refused retry loop prints once, then a count when it changes). */
export function changeLogger(log: (line: string) => void = console.log) {
	const last = new Map<string, { line: string; repeats: number }>();
	return (key: string, line: string) => {
		const seen = last.get(key);
		if (seen?.line === line) {
			seen.repeats++;
			return;
		}
		if (seen?.repeats) log(`${seen.line} (x${seen.repeats + 1} so far)`);
		last.set(key, { line, repeats: 0 });
		log(line);
	};
}
