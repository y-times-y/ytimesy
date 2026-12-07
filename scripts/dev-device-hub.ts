// The DeviceHub for scripts/desktop-dev.ts: the production hub's Durable
// Object and routes (src/server/edge/device-hub/) under `wrangler dev --local`,
// with its database calls answered from this process (dev-hub-ops.ts), behind
// the dev edge's URL. The desktop app's standing socket, presence, the push
// that wakes it when a turn is queued, `changed` notices, sealed inbox and
// live reads all take the production path; the web server's push
// (notifyDeviceHub) reaches it through YTIMESY_DEV_DEVICE_HUB_URL/SECRET.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { connect as netConnect } from "node:net";
import type { Duplex } from "node:stream";
import { isDeviceHubPath } from "../src/domain/device-hub-protocol";
import type { generateTurnBoxKeyPair } from "../src/domain/turn-box-grant";
import { developmentHubOps } from "../src/server/edge/device-hub/dev-hub-ops";
import { startHubHarness } from "../src/server/edge/device-hub/test-harness";

export type DevelopmentHub = Awaited<ReturnType<typeof startDevelopmentHub>>;

export async function startDevelopmentHub(
	keys: Awaited<ReturnType<typeof generateTurnBoxKeyPair>>,
) {
	const harness = await startHubHarness({ keys, ops: developmentHubOps() });
	const target = new URL(harness.url);
	// However this process ends, the hub's wrangler does not outlive it.
	process.on("exit", () => harness.killNow());
	return {
		/** What the web server pushes to (notifyDeviceHub). */
		url: harness.url,
		secret: harness.secret,
		/** The edge's route for the hub's paths: true when it took the request. */
		serve(
			request: IncomingMessage,
			response: import("node:http").ServerResponse,
		) {
			const path = new URL(request.url ?? "/", "http://x").pathname;
			if (!isDeviceHubPath(path)) return false;
			const upstream = httpRequest(
				{
					host: target.hostname,
					port: target.port,
					method: request.method,
					path: request.url,
					headers: request.headers,
				},
				(answer) => {
					response.writeHead(answer.statusCode ?? 502, answer.headers);
					answer.pipe(response);
				},
			);
			upstream.on("error", () => {
				response.writeHead(502);
				response.end();
			});
			request.pipe(upstream);
			return true;
		},
		/** The computer's WebSocket upgrade: the bytes go through unchanged. */
		upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
			const upstream = netConnect(Number(target.port), target.hostname, () => {
				upstream.write(
					`${request.method} ${request.url} HTTP/1.1\r\n${Object.entries(
						request.headers,
					)
						.map(([name, value]) => `${name}: ${value}`)
						.join("\r\n")}\r\n\r\n`,
				);
				if (head.length) upstream.write(head);
				socket.pipe(upstream);
				upstream.pipe(socket);
			});
			upstream.on("error", () => socket.destroy());
			socket.on("error", () => upstream.destroy());
		},
		stop: () => harness.dispose(),
	};
}
