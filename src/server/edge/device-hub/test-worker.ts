/**
 * The DeviceHub as a tiny Worker for the miniflare tests (test-harness.ts):
 * the real Durable Object and the real route code, with the database replaced
 * by calls to a counting HTTP server the test runs (env.OPS_URL). Not shipped.
 */
import { DeviceHubObject, type DeviceHubOps } from "./device-hub-object";
import { routeDeviceHub } from "./device-hub-routes";

type Env = {
	HUB: DurableObjectNamespace;
	OPS_URL: string;
	PUBLIC_KEY: string;
	DELIVERY_SECRET: string;
	FAST: string;
	MANY_STARTS: string;
};

async function call(env: Env, op: string, body: unknown) {
	const response = await fetch(`${env.OPS_URL}/${op}`, {
		method: "POST",
		body: JSON.stringify(body),
	});
	return (await response.json()) as Record<string, unknown>;
}

export class TestHub extends DeviceHubObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		if (env.FAST === "1")
			this.timing = {
				firstByteMs: 600,
				idleMs: 600,
				viewerStallMs: 2_000,
				maxResponseBytes: 64 * 1024 * 1024,
				offlineGraceMs: 400,
				presenceWriteMs: 700,
				reconnectFloorMs: 400,
			};
		// Past the connection bound the next one is let in at once, not after the floor.
		if (env.MANY_STARTS === "1")
			this.timing = { ...this.timing, reconnectFloorMs: 0 };
	}
	protected ops(): DeviceHubOps {
		const env = this.env;
		return {
			present: async (userId, deviceId, input) =>
				Boolean(
					(await call(env, "present", { userId, deviceId, ...input })).active,
				),
			offline: async (userId, deviceId) => {
				await call(env, "offline", { userId, deviceId });
			},
			changed: async (userId, chatId) => {
				await call(env, "changed", { userId, chatId });
			},
		};
	}
}

export default {
	fetch(request: Request, env: Env) {
		return routeDeviceHub(request, {
			hub: (deviceId) => env.HUB.getByName(deviceId),
			publicKey: env.PUBLIC_KEY,
			deliverySecret: env.DELIVERY_SECRET,
			deviceUsers: new Set(["*"]),
			localFirst: () => true,
			localOnly: () => true,
			ops: {
				deviceActive: async (userId, deviceId) =>
					Boolean((await call(env, "active", { userId, deviceId })).active),
				inboxList: async (userId, deviceId) =>
					((await call(env, "inbox-list", { userId, deviceId }))
						.rows as never) ?? [],
				inboxAck: async (userId, deviceId, ids) =>
					Number((await call(env, "inbox-ack", { userId, deviceId, ids })).n),
			},
		});
	},
};
