import { signDeliveryRequest } from "#/domain/delivery-auth";
import { DEVICE_HUB_PATHS } from "#/domain/device-hub-protocol";
import { executorFetch } from "./executor-fetch";
import { realtimeDeliveryConfiguration } from "./realtime-delivery";

/**
 * The server's push to a computer (docs/design/local-first-chats.md 3.5): when
 * a turn is queued for a device, or a sealed message waits for it, the edge's
 * DeviceHub for that computer is told, and it sends a wake frame down the
 * computer's standing socket. The computer then claims as before (the claim is
 * unchanged: per-turn grant, single use, skip-locked). This costs no database
 * query. Best effort: when the socket is down the push is simply not
 * delivered, and the computer claims at its next connect or by its fallback
 * poll.
 */
export async function notifyDeviceHub(
	deviceId: string,
	why: "turn" | "inbox" | "settings" = "turn",
): Promise<boolean> {
	try {
		const config = realtimeDeliveryConfiguration();
		if (!config) return false;
		const url = `${config.url}${DEVICE_HUB_PATHS.notify}`;
		const body = JSON.stringify({ deviceId, why });
		const response = await executorFetch(url, {
			method: "POST",
			headers: {
				...(await signDeliveryRequest(config.secret, "POST", url, body)),
				"Content-Type": "application/json",
			},
			body,
			signal: AbortSignal.timeout(3_000),
		});
		const answer = (await response.json().catch(() => null)) as {
			delivered?: boolean;
		} | null;
		return response.ok && answer?.delivered === true;
	} catch {
		return false;
	}
}

/** Closes a removed computer's standing socket now (the periodic presence check would find it within minutes). */
export async function revokeDeviceHub(deviceId: string): Promise<void> {
	try {
		const config = realtimeDeliveryConfiguration();
		if (!config) return;
		const url = `${config.url}${DEVICE_HUB_PATHS.revoke}`;
		const body = JSON.stringify({ deviceId });
		const response = await executorFetch(url, {
			method: "POST",
			headers: {
				...(await signDeliveryRequest(config.secret, "POST", url, body)),
				"Content-Type": "application/json",
			},
			body,
			signal: AbortSignal.timeout(3_000),
		});
		await response.body?.cancel().catch(() => undefined);
	} catch {
		// The next presence write finds the revocation.
	}
}
