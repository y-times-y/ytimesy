import {
	COMPUTER_LIST_CHAT,
	COMPUTER_OPS,
	isWriteOp,
	type ReadArgs,
	readArgs,
} from "#/domain/device-hub-protocol";
import {
	sealedContext,
	sealToPublicKey,
	toBase64Url,
} from "#/domain/sealed-box";
import { sealedMessage } from "#/domain/sealed-message";
import type { ServerTiming } from "#/domain/server-timing";
import {
	localFirstEnabledFor,
	localOnlyEnabledFor,
} from "#/domain/turn-executor";
import { deviceRemoteStarts } from "../adapters/local-devices";
import {
	json,
	type LiveReadDeps,
	type LiveReadViewer,
	liveReadDefaults,
	relayRead,
	SEND_MAX_PLAINTEXT_BYTES,
	timedLookup,
	userReadAllowed,
} from "./local-live-read";

export type ComputerDeps = LiveReadDeps & {
	/** Whether a user is on the local-only rollout (YTIMESY_LOCAL_ONLY). */
	readonly localOnly: (userId: string) => boolean;
	/** The person's "other devices may start chats here" setting, as the account holds it. */
	readonly remoteStarts: typeof deviceRemoteStarts;
};
export const computerDefaults: ComputerDeps = {
	...liveReadDefaults,
	// On both rollouts, as the computers view says.
	localOnly: (userId) =>
		localFirstEnabledFor(userId) && localOnlyEnabledFor(userId),
	remoteStarts: deviceRemoteStarts,
};

/** What a browser may name in each op's arguments: nothing else is relayed (the edge adds the rest). */
const ALLOWED_ARGS: Record<string, readonly string[]> = {
	list: ["cursor", "limit", "query"],
	send: ["newChat"],
	stop: ["itemId"],
	queued: ["act"],
	place: ["newChat"],
};

const MESSAGE_ID = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * What the web asks of a local-only user's computer as a whole, live and with
 * no record kept here (docs/design/local-only-chats.md 4.3): its list of
 * chats and project groups, a message into a chat (sealed to the computer's
 * key and relayed to it only while it is online: an off computer takes
 * nothing and nothing waits), Stop, and a place to start a chat. The computer
 * is named by the page and must be the signed-in user's; it answers from its
 * own store and checks everything again. The person's remote-starts setting
 * is signed into the arguments here (it is the account's), never taken from
 * the browser.
 */
export async function computerOp(
	input: {
		userId: string;
		deviceId: string;
		op: string;
		/** The chat a send or a stop is for. */
		chatId?: string;
		args?: unknown;
		/** A send's message (text and route), sealed here to the computer's key. */
		payload?: unknown;
		messageId?: string;
		viewer: LiveReadViewer;
		/** Where the time goes (the endpoint's Server-Timing). */
		timing?: ServerTiming;
	},
	deps: ComputerDeps = computerDefaults,
): Promise<Response> {
	if (!deps.enabled(input.userId) || !deps.localOnly(input.userId))
		return json("unavailable", 404);
	if (!(COMPUTER_OPS as readonly string[]).includes(input.op))
		return json("bad-request", 400);
	const parsed = readArgs.safeParse(input.args ?? {});
	if (!parsed.success) return json("bad-request", 400);
	// These are the edge's to set; whatever the browser sent is dropped.
	const {
		starts: _starts,
		sealed: _sealed,
		messageId: _messageId,
		...given
	} = parsed.data;
	const args: ReadArgs = { ...given };
	const allowed = ALLOWED_ARGS[input.op] ?? [];
	if (Object.keys(args).some((key) => !allowed.includes(key)))
		return json("bad-request", 400);
	const device = await timedLookup(input.timing, () =>
		deps.device(input.userId, input.deviceId),
	);
	if (!device) return json("computer-gone", 404);
	// Fail closed: a computer that is off shows nothing and takes nothing.
	if (!device.online) return json("computer-off", 404);
	if (!device.remoteReads) return json("reads-off", 403);
	if (input.op === "stop" && !input.chatId) return json("bad-request", 400);
	if (input.op === "place" && !args.newChat) return json("bad-request", 400);
	if (input.op === "list" && (input.chatId || args.newChat))
		return json("bad-request", 400);
	const queued = input.op === "queued";
	if (queued && !args.act) return json("bad-request", 400);
	if (isWriteOp(input.op) && input.op !== "stop" && !queued)
		args.starts =
			(await timedLookup(input.timing, () =>
				deps.remoteStarts(input.userId, input.deviceId),
			)) === true;
	let chatId = input.chatId ?? COMPUTER_LIST_CHAT;
	if (input.op === "send" || queued) {
		if (!input.chatId) return json("bad-request", 400);
		if (!input.messageId || !MESSAGE_ID.test(input.messageId))
			return json("bad-request", 400);
		args.messageId = input.messageId;
	}
	// A send's message, or a waiting one's new text: sealed to the computer.
	if (
		input.chatId &&
		input.messageId &&
		(input.op === "send" || (queued && input.payload !== undefined))
	) {
		if (!device.publicKey) return json("no-key", 409);
		const message = sealedMessage.safeParse(input.payload);
		if (!message.success) return json("bad-request", 400);
		const plaintext = new TextEncoder().encode(JSON.stringify(message.data));
		if (plaintext.length > SEND_MAX_PLAINTEXT_BYTES)
			return json("too-large", 413);
		args.sealed = toBase64Url(
			await sealToPublicKey(
				device.publicKey,
				plaintext,
				sealedContext(input.deviceId, input.chatId, input.messageId),
			),
		);
		chatId = input.chatId;
	}
	if (!userReadAllowed(input.userId, deps.now()))
		return json("rate-limited", 429);
	return relayRead(deps, {
		userId: input.userId,
		chatId,
		deviceId: input.deviceId,
		op: input.op,
		args,
		viewer: input.viewer,
		...(input.timing ? { timing: input.timing } : {}),
	});
}
