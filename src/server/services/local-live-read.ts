import { z } from "zod";
import { signDeliveryRequest } from "#/domain/delivery-auth";
import {
	argsDigest,
	CHAT_READ_OPS,
	DEVICE_HUB_PATHS,
	HUB_USER_INPUTS_PER_MINUTE,
	HUB_USER_READS_PER_MINUTE,
	type ReadArgs,
	readArgs,
} from "#/domain/device-hub-protocol";
import { sealedContext, sealToPublicKey } from "#/domain/sealed-box";
import { sealedMessage } from "#/domain/sealed-message";
import type { ServerTiming } from "#/domain/server-timing";
import { issueReadRequest } from "#/domain/turn-box-grant";
import { localFirstEnabledFor } from "#/domain/turn-executor";
import {
	deviceHubConfiguration,
	notifyDeviceHub,
} from "../adapters/device-hub-notify";
import { executorFetch } from "../adapters/executor-fetch";
import { enqueueInbox } from "../adapters/local-chat-inbox";
import {
	chatIsExistingOnDevice,
	chatPlacement,
	deviceForLiveRead,
	deviceRemoteStarts,
} from "../adapters/local-devices";

/**
 * Live reads and sealed sends for a chat that lives on a computer
 * (docs/design/local-first-chats.md 3.5 and 3.6), as the web Worker serves
 * them to a browser or a phone. The Worker checks who may ask and for what,
 * signs a short-lived envelope, and relays through the computer's DeviceHub;
 * the computer checks everything again.
 */

const PLAIN: Record<string, string> = {
	"computer-off": "Your computer is off. Turn it on to read this chat.",
	"computer-gone":
		"This chat's computer is no longer paired with your account.",
	"reads-off":
		"Reading chats on this computer from other devices is turned off there.",
	"not-local": "This chat does not live on a computer.",
	unavailable: "Reading chats on your computer is not available yet.",
	"rate-limited": "Too many reads. Try again in a moment.",
	"starts-off": "New chats from other devices are off on this computer.",
	"no-key": "This computer is not ready yet.",
	busy: "Too many messages are waiting.",
	"too-large": "That message is too long.",
};

export const json = (error: string, status: number, extra: object = {}) =>
	Response.json(
		{ error, message: PLAIN[error] ?? error, ...extra },
		{ status, headers: { "cache-control": "no-store" } },
	);

export type LiveReadViewer = { readonly id: string; readonly label: string };

/** Times a database lookup as the hop `db` (nothing when no timing is kept). */
export const timedLookup = <T>(
	timing: ServerTiming | undefined,
	work: () => Promise<T>,
) => (timing ? timing.time("db", work) : work());

export type LiveReadDeps = {
	readonly enabled: (userId: string) => boolean;
	readonly placement: typeof chatPlacement;
	readonly device: typeof deviceForLiveRead;
	readonly edgeKeys: () => { privateKey: string } | null;
	readonly delivery: () => { url: string; secret: string } | null;
	readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
	readonly now: () => number;
};

export const liveReadDefaults: LiveReadDeps = {
	enabled: (userId) => localFirstEnabledFor(userId),
	placement: chatPlacement,
	device: deviceForLiveRead,
	edgeKeys: () => {
		const privateKey = process.env.TURN_BOX_EDGE_PRIVATE_KEY?.trim();
		return privateKey ? { privateKey } : null;
	},
	delivery: () => {
		try {
			return deviceHubConfiguration();
		} catch {
			return null;
		}
	},
	fetch: (url, init) => executorFetch(url, init),
	now: Date.now,
};

/** Reads per user per minute in this isolate (best effort; the computer's hub limits its own too). */
const windows = new Map<string, number[]>();
export function userReadAllowed(
	userId: string,
	now: number,
	/** The channel's inputs (keystrokes, clicks) count in a lane of their own. */
	lane: "read" | "input" = "read",
) {
	const key = lane === "input" ? `input|${userId}` : userId;
	const limit =
		lane === "input" ? HUB_USER_INPUTS_PER_MINUTE : HUB_USER_READS_PER_MINUTE;
	const recent = (windows.get(key) ?? []).filter((at) => now - at < 60_000);
	if (recent.length >= limit) {
		windows.set(key, recent);
		return false;
	}
	recent.push(now);
	windows.set(key, recent);
	if (windows.size > 5_000) windows.clear();
	return true;
}
export function resetReadWindows() {
	windows.clear();
}

/**
 * Reads one op of a chat live from its computer. Returns the relayed
 * newline-delimited stream (it always ends with an end or error line), or a
 * JSON refusal before the stream starts.
 */
export async function liveRead(
	input: {
		userId: string;
		sessionId: string;
		/**
		 * The computer that holds the chat, named by the page: only for a user on
		 * the local-only rollout, whose local chats have no record here to find
		 * the computer from. The computer checks the chat is its own.
		 */
		deviceId?: string;
		op: string;
		args?: unknown;
		viewer: LiveReadViewer;
		/** Where the time goes (the endpoint's Server-Timing). */
		timing?: ServerTiming;
	},
	deps: LiveReadDeps & {
		readonly localOnly?: (userId: string) => boolean;
	} = liveReadDefaults,
): Promise<Response> {
	if (!deps.enabled(input.userId)) return json("unavailable", 404);
	const op = z.enum(CHAT_READ_OPS).safeParse(input.op);
	const args = readArgs.safeParse(input.args ?? {});
	if (!op.success || !args.success) return json("bad-request", 400);
	// The computer ops have their own door (computerOp); a chat read never carries them.
	if (args.data.starts !== undefined || args.data.sealed !== undefined)
		return json("bad-request", 400);
	let placed: { place: "device"; deviceId: string | null } | null;
	if (input.deviceId !== undefined) {
		if (!deps.localOnly?.(input.userId)) return json("unavailable", 404);
		placed = { place: "device", deviceId: input.deviceId };
	} else {
		const found = await timedLookup(input.timing, () =>
			deps.placement(input.userId, input.sessionId),
		);
		if (!found || found.place !== "device") return json("not-local", 404);
		placed = found;
	}
	if (!placed.deviceId) return json("computer-gone", 404);
	const deviceId = placed.deviceId;
	const device = await timedLookup(input.timing, () =>
		deps.device(input.userId, deviceId),
	);
	if (!device) return json("computer-gone", 404);
	// Fail closed: a computer that is off shows nothing of its chats.
	if (!device.online) return json("computer-off", 404);
	if (!device.remoteReads) return json("reads-off", 403);
	if (!userReadAllowed(input.userId, deps.now()))
		return json("rate-limited", 429);
	// A titles read may name only chats of this user on this same computer
	// (a chat read by computer: the computer names only its own).
	if (
		input.deviceId === undefined &&
		op.data === "titles" &&
		args.data.chatIds
	) {
		for (const chatId of args.data.chatIds) {
			const other = await timedLookup(input.timing, () =>
				deps.placement(input.userId, chatId),
			);
			if (
				!other ||
				other.place !== "device" ||
				other.deviceId !== placed.deviceId
			)
				return json("not-local", 404);
		}
	}
	return relayRead(deps, {
		userId: input.userId,
		chatId: input.sessionId,
		deviceId: placed.deviceId,
		op: op.data,
		args: args.data,
		viewer: input.viewer,
		...(input.timing ? { timing: input.timing } : {}),
	});
}

/**
 * Signs the envelope for one op and relays it through the computer's hub:
 * the newline-delimited stream back, or a plain refusal before it starts.
 * The checks of who may ask are the callers'; the computer checks again.
 */
export async function relayRead(
	deps: LiveReadDeps,
	input: {
		userId: string;
		chatId: string;
		deviceId: string;
		op: string;
		args: ReadArgs;
		viewer: LiveReadViewer;
		timing?: ServerTiming;
	},
): Promise<Response> {
	const keys = deps.edgeKeys();
	const delivery = deps.delivery();
	if (!keys || !delivery) return json("unavailable", 503);
	const signStarted = performance.now();
	const envelope = await issueReadRequest(
		keys.privateKey,
		{
			userId: input.userId,
			chatId: input.chatId,
			deviceId: input.deviceId,
			op: input.op,
			argsDigest: await argsDigest(input.args),
			viewerId: input.viewer.id,
			viewerLabel: input.viewer.label.slice(0, 64),
		},
		deps.now(),
	);
	const url = `${delivery.url}${DEVICE_HUB_PATHS.read}`;
	const body = JSON.stringify({
		envelope,
		args: input.args satisfies ReadArgs,
	});
	const signed = await signDeliveryRequest(delivery.secret, "POST", url, body);
	input.timing?.add("sign", performance.now() - signStarted);
	const edgeStarted = performance.now();
	let response: Response;
	try {
		response = await deps.fetch(url, {
			method: "POST",
			headers: { ...signed, "content-type": "application/json" },
			body,
		});
	} catch {
		return json("computer-off", 404);
	} finally {
		// Until the edge's answer starts: the computer's own time is in the stream's end line.
		input.timing?.add("edge", performance.now() - edgeStarted);
	}
	const edgeTiming = response.headers.get("server-timing");
	if (response.status === 200 && response.body)
		return new Response(response.body, {
			headers: {
				"content-type": "application/x-ndjson",
				"cache-control": "no-store",
				"x-accel-buffering": "no",
				...(edgeTiming ? { "server-timing": edgeTiming } : {}),
			},
		});
	await response.body?.cancel().catch(() => undefined);
	if (response.status === 404) return json("computer-off", 404);
	if (response.status === 429) return json("rate-limited", 429);
	return json("unavailable", response.status >= 500 ? 503 : 502);
}

export type SendDeps = LiveReadDeps & {
	readonly remoteStarts: typeof deviceRemoteStarts;
	readonly existingChat: typeof chatIsExistingOnDevice;
	readonly enqueue: typeof enqueueInbox;
	readonly push: typeof notifyDeviceHub;
};
export const sendDefaults: SendDeps = {
	...liveReadDefaults,
	remoteStarts: deviceRemoteStarts,
	existingChat: chatIsExistingOnDevice,
	enqueue: enqueueInbox,
	push: notifyDeviceHub,
};

export const SEND_MAX_PLAINTEXT_BYTES = 200 * 1024;

/**
 * A message from another device to a computer's chat, through the sealed
 * transit queue: sealed to the computer's public key, stored until the
 * computer takes it (10 minutes at most), and pushed over its standing
 * socket. The computer's "other devices may start chats here" setting gates
 * it, as it gates every remote start (docs/local-execution.md, "Remote
 * starts"). A computer that is off still takes the message into the queue,
 * where it waits sealed (the answer says `offline: true`); one that never
 * published a key cannot be sent to.
 */
export async function sendToLocalChat(
	input: {
		userId: string;
		sessionId: string;
		messageId: string;
		/** What the computer opens: the message and its settings (JSON). */
		payload: unknown;
	},
	deps: SendDeps = sendDefaults,
): Promise<Response> {
	if (!deps.enabled(input.userId)) return json("unavailable", 404);
	if (!/^[A-Za-z0-9_-]{8,128}$/.test(input.messageId))
		return json("bad-request", 400);
	const placed = await deps.placement(input.userId, input.sessionId);
	if (!placed || placed.place !== "device") return json("not-local", 404);
	if (!placed.deviceId) return json("computer-gone", 404);
	const device = await deps.device(input.userId, placed.deviceId);
	if (!device) return json("computer-gone", 404);
	// The setting gates starting NEW chats here. A message into a chat that
	// already lives on this computer (a top-level chat placed on this very
	// device) is a follow-up and passes while it is off. A send never creates
	// a chat or changes its computer or folder (remote-starts.ts).
	if (
		!(await deps.remoteStarts(input.userId, placed.deviceId)) &&
		!(await deps.existingChat(input.userId, input.sessionId, placed.deviceId))
	)
		return json("starts-off", 403);
	if (!device.publicKey) return json("no-key", 409);
	// Only what the computer can start is queued: text, a local route, a variant.
	const message = sealedMessage.safeParse(input.payload);
	if (!message.success) return json("bad-request", 400);
	const plaintext = new TextEncoder().encode(JSON.stringify(message.data));
	if (plaintext.length > SEND_MAX_PLAINTEXT_BYTES)
		return json("too-large", 413);
	const sealed = await sealToPublicKey(
		device.publicKey,
		plaintext,
		sealedContext(placed.deviceId, input.sessionId, input.messageId),
	);
	const queued = await deps.enqueue({
		userId: input.userId,
		deviceId: placed.deviceId,
		chatId: input.sessionId,
		messageId: input.messageId,
		sealed,
		recipientKey: device.publicKey,
	});
	if (queued === "full") return json("busy", 429);
	if (queued === "too-large") return json("too-large", 413);
	if (device.online) await deps.push(placed.deviceId, "inbox");
	return Response.json(
		{ status: queued, ...(device.online ? {} : { offline: true }) },
		{
			status: queued === "queued" ? 202 : 200,
			headers: { "cache-control": "no-store" },
		},
	);
}
