import { z } from "zod";
import { verifyDeliveryRequest } from "../../../domain/delivery-auth";
import {
	argsDigest,
	COMPUTER_OPS,
	DEVICE_HUB_CONNECT_PATH,
	DEVICE_HUB_KEY_PATH,
	DEVICE_HUB_PATHS,
	DEVICE_INBOX_ACK_PATH,
	DEVICE_INBOX_PATH,
	readArgs,
} from "../../../domain/device-hub-protocol";
import {
	createServerTiming,
	withServerTiming,
} from "../../../domain/server-timing";
import {
	presentedTurnBoxToken,
	verifyDeviceIdentity,
	verifyReadRequest,
} from "../../../domain/turn-box-grant";

/**
 * The edge Worker's front of the DeviceHub: who may open a computer's socket,
 * and the web Worker's signed calls (a live read, the push, a revocation).
 * Everything here authenticates BEFORE a Durable Object is touched; the object
 * re-checks only what is its own (nonce, rate, sizes).
 */
export type HubStub = { fetch(request: Request): Promise<Response> };

/** A sealed message waiting for a computer, as the computer fetches it. */
export type InboxRow = {
	id: string;
	chatId: string;
	messageId: string;
	/** base64url of the sealed box (domain/sealed-box.ts). */
	sealed: string;
	/** The public key it was sealed to (a rotated key still opens what was sealed to the old one). */
	recipientKey: string;
	createdAt: string;
};

export type DeviceHubRouteDeps = {
	hub(deviceId: string): HubStub;
	/** The edge's Ed25519 public key (raw, base64). */
	publicKey: string;
	/** The shared secret of the web Worker's signed deliveries; absent: those routes answer 503. */
	deliverySecret: string | undefined;
	/** YTIMESY_LOCAL_DEVICES: who may hold a hub connection at all. */
	deviceUsers: ReadonlySet<string>;
	/** YTIMESY_LOCAL_FIRST: whose chats may be read live and take sealed messages. */
	localFirst(userId: string): boolean;
	/**
	 * YTIMESY_LOCAL_ONLY: whose computers the web may list and write to live
	 * (list, send, stop, place). Absent: nobody (the route fails closed).
	 */
	localOnly?(userId: string): boolean;
	ops: {
		deviceActive(userId: string, deviceId: string): Promise<boolean>;
		inboxList(userId: string, deviceId: string): Promise<InboxRow[]>;
		inboxAck(userId: string, deviceId: string, ids: string[]): Promise<number>;
	};
	now?: () => number;
};

/** The largest body of a signed read: arguments, and a sealed message for a send. */
const READ_BODY_MAX = 320_000;

const json = (value: unknown, status = 200) =>
	Response.json(value, { status, headers: { "cache-control": "no-store" } });
const refuse = (error: string, status: number) => json({ error }, status);

const readBody = z.object({
	envelope: z.string().max(1024),
	args: readArgs.default({}),
});
const hubBody = z.object({
	deviceId: z.uuid(),
	why: z.enum(["turn", "inbox", "settings"]).optional(),
});
const ackBody = z.object({ ids: z.array(z.uuid()).min(1).max(50) });

export async function routeDeviceHub(
	request: Request,
	deps: DeviceHubRouteDeps,
): Promise<Response> {
	const now = deps.now ?? Date.now;
	const path = new URL(request.url).pathname;

	// The computer's own calls: the device identity is the credential.
	if (
		path === DEVICE_HUB_CONNECT_PATH ||
		path === DEVICE_HUB_KEY_PATH ||
		path === DEVICE_INBOX_PATH ||
		path === DEVICE_INBOX_ACK_PATH
	) {
		const expected =
			path === DEVICE_HUB_CONNECT_PATH || path === DEVICE_HUB_KEY_PATH
				? "GET"
				: "POST";
		if (request.method !== expected) return new Response(null, { status: 405 });
		const device = await verifyDeviceIdentity(
			deps.publicKey,
			presentedTurnBoxToken(request.headers),
			now(),
		);
		if (!device) return refuse("unauthorized", 401);
		if (!(deps.deviceUsers.has("*") || deps.deviceUsers.has(device.userId)))
			return refuse("forbidden", 403);
		// Revocation is checked here on every connect, and again at each presence write.
		if (!(await deps.ops.deviceActive(device.userId, device.deviceId)))
			return refuse("forbidden", 403);
		if (path === DEVICE_HUB_KEY_PATH)
			return json({ publicKey: deps.publicKey });
		if (path === DEVICE_INBOX_PATH) {
			if (!deps.localFirst(device.userId)) return json({ messages: [] });
			return json({
				messages: await deps.ops.inboxList(device.userId, device.deviceId),
			});
		}
		if (path === DEVICE_INBOX_ACK_PATH) {
			const body = ackBody.safeParse(await request.json().catch(() => null));
			if (!body.success) return refuse("bad-request", 400);
			return json({
				deleted: await deps.ops.inboxAck(
					device.userId,
					device.deviceId,
					body.data.ids,
				),
			});
		}
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
			return new Response(null, { status: 426 });
		const forwarded = new Request(request);
		forwarded.headers.delete("authorization");
		forwarded.headers.set("x-hub-user", device.userId);
		forwarded.headers.set("x-hub-device", device.deviceId);
		return deps.hub(device.deviceId).fetch(forwarded);
	}

	// The web Worker's signed calls.
	if (!Object.values(DEVICE_HUB_PATHS).includes(path as never))
		return new Response(null, { status: 404 });
	if (request.method !== "POST") return new Response(null, { status: 405 });
	if (!deps.deliverySecret) return new Response(null, { status: 503 });
	const timing = createServerTiming();
	const verifyStarted = performance.now();
	let text: string;
	try {
		text = await request.text();
	} catch {
		return refuse("bad-request", 400);
	}
	// A read is small; a send carries a sealed message (at most 300 000 characters of it).
	if (text.length > (path === DEVICE_HUB_PATHS.read ? READ_BODY_MAX : 16_384))
		return refuse("too-large", 413);
	if (!(await verifyDeliveryRequest(deps.deliverySecret, request, text)))
		return refuse("unauthorized", 401);
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return refuse("bad-request", 400);
	}

	if (path === DEVICE_HUB_PATHS.read) {
		const body = readBody.safeParse(value);
		if (!body.success) return refuse("bad-request", 400);
		const envelope = await verifyReadRequest(
			deps.publicKey,
			body.data.envelope,
			now(),
		);
		if (!envelope) return refuse("expired", 401);
		if (!deps.localFirst(envelope.userId)) return refuse("forbidden", 403);
		// The computer as a whole (its list, a send, a stop, a place) only for a user on the local-only rollout.
		if (
			(COMPUTER_OPS as readonly string[]).includes(envelope.op) &&
			!deps.localOnly?.(envelope.userId)
		)
			return refuse("forbidden", 403);
		// The arguments are the ones the edge signed for.
		if ((await argsDigest(body.data.args)) !== envelope.argsDigest)
			return refuse("forbidden", 403);
		timing.add("verify", performance.now() - verifyStarted);
		const hubStarted = performance.now();
		const answer = await deps.hub(envelope.deviceId).fetch(
			new Request("https://hub.internal/read", {
				method: "POST",
				body: JSON.stringify({
					envelope: body.data.envelope,
					args: body.data.args,
					nonce: envelope.nonce,
					expiresAt: envelope.expiresAt,
					// The channel's inputs travel in their own lane (signed: the op is the edge's).
					...(envelope.op === "input" ? { lane: "input" } : {}),
				}),
			}),
		);
		// Until the hub's answer starts (it starts before the computer answers): durations only.
		timing.add("hub", performance.now() - hubStarted);
		return withServerTiming(answer, timing);
	}

	const body = hubBody.safeParse(value);
	if (!body.success) return refuse("bad-request", 400);
	const target = DEVICE_HUB_PATHS[
		path === DEVICE_HUB_PATHS.notify
			? "notify"
			: path === DEVICE_HUB_PATHS.revoke
				? "revoke"
				: "state"
	].replace("/device-hub/v1", "https://hub.internal");
	return deps.hub(body.data.deviceId).fetch(
		new Request(target, {
			method: "POST",
			body: JSON.stringify({ why: body.data.why }),
		}),
	);
}
