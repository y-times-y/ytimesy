import {
	CHANNEL_SEALED_MAX_BYTES,
	channelOpOf,
	channelRequest,
} from "#/domain/remote-channel";
import {
	sealedContext,
	sealToPublicKey,
	toBase64Url,
} from "#/domain/sealed-box";
import {
	createServerTiming,
	type ServerTiming,
	withServerTiming,
} from "#/domain/server-timing";
import { computerDefaults } from "./local-live-computer";
import {
	json,
	type LiveReadDeps,
	type LiveReadViewer,
	relayRead,
	userReadAllowed,
} from "./local-live-read";

export type ChannelDeps = LiveReadDeps & {
	/** Whether a user is on the local-only rollout (a computer named by the page). */
	readonly localOnly: (userId: string) => boolean;
};
export const channelDefaults: ChannelDeps = computerDefaults;

function requestId() {
	const bytes = crypto.getRandomValues(new Uint8Array(18));
	return toBase64Url(bytes);
}

/**
 * One call of the web's channel to the app on a computer, for a chat that
 * lives there (src/domain/remote-channel.ts): the right panel's Files and
 * Diff (and later Terminal and Browser). Who may ask is checked here as for a
 * live read; the request is sealed to the computer's key for exactly this
 * chat and a fresh request id, so the edge and the hub see the op and sizes
 * only; the computer opens it, decides by the browser's scope and answers
 * from its own disk. The answer is the relayed newline-delimited stream, or
 * a plain refusal before it starts, with `Server-Timing` saying where the
 * time went.
 */
export async function channelCall(
	input: {
		userId: string;
		chatId: string;
		/** The computer, named by the page: only for a user on the local-only rollout. */
		deviceId?: string;
		request: unknown;
		viewer: LiveReadViewer;
		timing?: ServerTiming;
	},
	deps: ChannelDeps = channelDefaults,
): Promise<Response> {
	// The endpoint (sockets/local-live-read.ts) writes Server-Timing for the
	// timing it hands in; called on its own, this writes it.
	const own = !input.timing;
	const timing = input.timing ?? createServerTiming();
	const finish = (response: Response) =>
		own
			? withServerTiming(response, timing, {
					upstream: response.headers.get("server-timing"),
					prefix: "edge-",
				})
			: response;
	const refused = (error: string, status: number) =>
		finish(json(error, status));
	if (!deps.enabled(input.userId)) return refused("unavailable", 404);
	const parsed = channelRequest.safeParse(input.request);
	if (!parsed.success) return refused("bad-request", 400);
	const plaintext = new TextEncoder().encode(JSON.stringify(parsed.data));
	if (plaintext.length > CHANNEL_SEALED_MAX_BYTES)
		return refused("too-large", 413);
	const found = await timing.time("db", async () => {
		let deviceId: string | null;
		if (input.deviceId !== undefined) {
			if (!deps.localOnly(input.userId)) return "unavailable" as const;
			deviceId = input.deviceId;
		} else {
			const placed = await deps.placement(input.userId, input.chatId);
			if (!placed || placed.place !== "device") return "not-local" as const;
			deviceId = placed.deviceId;
		}
		if (!deviceId) return "computer-gone" as const;
		const device = await deps.device(input.userId, deviceId);
		if (!device) return "computer-gone" as const;
		return { deviceId, device };
	});
	if (found === "unavailable" || found === "not-local")
		return refused(found, 404);
	if (found === "computer-gone") return refused(found, 404);
	const { deviceId, device } = found;
	// Fail closed: a computer that is off shows nothing and takes nothing.
	if (!device.online) return refused("computer-off", 404);
	if (!device.remoteReads) return refused("reads-off", 403);
	if (!device.publicKey) return refused("no-key", 409);
	const op = channelOpOf(parsed.data.call);
	if (
		!userReadAllowed(
			input.userId,
			deps.now(),
			op === "input" ? "input" : "read",
		)
	)
		return refused("rate-limited", 429);
	const messageId = requestId();
	const publicKey = device.publicKey;
	const sealed = await timing.time("seal", async () =>
		toBase64Url(
			await sealToPublicKey(
				publicKey,
				plaintext,
				sealedContext(deviceId, input.chatId, messageId),
			),
		),
	);
	// The relay times its signing and the edge, and passes the edge's own on.
	return finish(
		await relayRead(deps, {
			userId: input.userId,
			chatId: input.chatId,
			deviceId,
			op,
			args: { messageId, sealed },
			viewer: input.viewer,
			timing,
		}),
	);
}
