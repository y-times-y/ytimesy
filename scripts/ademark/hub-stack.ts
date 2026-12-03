// A test stack that runs the REAL DeviceHub (the Durable Object and route code
// under `wrangler dev --local`, src/server/edge/device-hub/) with a counting
// stand-in for the database, behind one "edge" URL the desktop app is paired
// with, plus a tiny page server the app loads as its web origin.
//
//   - Hub paths (connect, key, inbox, inbox ack) go to the real hub Worker,
//     WebSocket upgrades included.
//   - Every other device path (claim, register, ...) is a recorded stand-in
//     (claim answers "nothing to run"), so a push-to-claim time is the moment
//     the claim request reaches this stack.
//   - Nothing here touches a hosted service or database. Own ports only.
//
// Used by scripts/ademark/hub-proof.ts. Not shipped.
import http from "node:http";
import net from "node:net";
import {
	DEVICE_HUB_CONNECT_PATH,
	DEVICE_HUB_KEY_PATH,
	DEVICE_INBOX_ACK_PATH,
	DEVICE_INBOX_PATH,
} from "../../src/domain/device-hub-protocol";
import {
	type HubHarness,
	startHubHarness,
} from "../../src/server/edge/device-hub/test-harness";

const HUB_PATHS = new Set([
	DEVICE_HUB_CONNECT_PATH,
	DEVICE_HUB_KEY_PATH,
	DEVICE_INBOX_PATH,
	DEVICE_INBOX_ACK_PATH,
]);

export type EdgeCall = { at: number; method: string; path: string };

export type HubStack = {
	harness: HubHarness;
	/** What the app is paired with (loopback). */
	edgeUrl: string;
	/** What the app loads as its web origin. */
	webUrl: string;
	/** Every request that reached the stand-in (not the hub), in order. */
	calls: EdgeCall[];
	stop(): Promise<void>;
};

export async function startHubStack(
	input: { edgePort: number; webPort: number; fast?: boolean } = {
		edgePort: 8761,
		webPort: 8762,
	},
): Promise<HubStack> {
	const harness = await startHubHarness({ fast: input.fast ?? false });
	const hub = new URL(harness.url);
	const calls: EdgeCall[] = [];

	const edge = http.createServer((request, response) => {
		const path = new URL(request.url ?? "/", "http://x").pathname;
		if (HUB_PATHS.has(path)) {
			const upstream = http.request(
				{
					host: hub.hostname,
					port: hub.port,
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
			return;
		}
		calls.push({ at: performance.now(), method: request.method ?? "", path });
		request.resume();
		request.on("end", () => {
			if (path === "/box/v1/device/claim") {
				response.writeHead(204);
				return response.end();
			}
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify({ ok: true }));
		});
	});
	// WebSocket upgrades to the hub: the bytes are piped through unchanged.
	edge.on("upgrade", (request, socket, head) => {
		const upstream = net.connect(Number(hub.port), hub.hostname, () => {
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
	});
	await new Promise<void>((resolve) =>
		edge.listen(input.edgePort, "127.0.0.1", resolve),
	);

	const web = http.createServer((_request, response) => {
		response.setHeader("content-type", "text/html");
		response.end(
			"<!doctype html><title>ytimesy hub stack</title><body>hub stack page</body>",
		);
	});
	await new Promise<void>((resolve) =>
		web.listen(input.webPort, "127.0.0.1", resolve),
	);

	return {
		harness,
		edgeUrl: `http://127.0.0.1:${input.edgePort}`,
		webUrl: `http://127.0.0.1:${input.webPort}`,
		calls,
		async stop() {
			edge.closeAllConnections();
			web.closeAllConnections();
			edge.close();
			web.close();
			await harness.dispose();
		},
	};
}
