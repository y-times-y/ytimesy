import { z } from "zod";
import { CHANNEL_OPS } from "./remote-channel";

/**
 * The standing connection between a computer and the edge's DeviceHub Durable
 * Object (docs/design/local-first-chats.md 3.5, docs/design/local-first-spike.md
 * section 4). One outbound WebSocket per computer carries: the server's push
 * ("a turn is queued, claim"; "a sealed message is waiting"), presence, and
 * live reads relayed for a web or phone viewer.
 *
 * Text frames, JSON, one object each. Rules measured in the spike:
 * - data frames carry at most 256 KB; the platform's own cap (32 MiB) is a
 *   guard, never a design point;
 * - a reader stream has a credit window of 4 frames (the device stops sending
 *   until the hub returns a credit, which it does once the viewer took the
 *   frame), so the hub never queues more than one window per request;
 * - every stream ends with an explicit `end` or `err` frame; a stream that
 *   stops without one is a failed stream (a vanished device looks like a
 *   complete HTTP body otherwise);
 * - the device runs its own liveness watchdog and never relies on a
 *   server-initiated close completing.
 */

/** The path a computer dials (device identity as the bearer). */
export const DEVICE_HUB_CONNECT_PATH = "/box/v1/device/hub";
/** The edge's public key for envelope checks (device identity as the bearer). */
export const DEVICE_HUB_KEY_PATH = "/box/v1/device/key";
/** Sealed messages waiting for this computer, and their deletion on ack (device identity). */
export const DEVICE_INBOX_PATH = "/box/v1/device/inbox";
export const DEVICE_INBOX_ACK_PATH = "/box/v1/device/inbox/ack";
/** The web Worker's signed calls into the hub (delivery signature, not a user credential). */
export const DEVICE_HUB_PATHS = {
	read: "/device-hub/v1/read",
	notify: "/device-hub/v1/notify",
	revoke: "/device-hub/v1/revoke",
	state: "/device-hub/v1/state",
} as const;

export function isDeviceHubPath(path: string) {
	return (
		path === DEVICE_HUB_CONNECT_PATH ||
		path === DEVICE_HUB_KEY_PATH ||
		path === DEVICE_INBOX_PATH ||
		path === DEVICE_INBOX_ACK_PATH ||
		path.startsWith("/device-hub/v1/")
	);
}

/** Data bytes per frame (UTF-8), and the largest text frame the hub accepts at all. */
export const HUB_FRAME_BYTES = 256 * 1024;
export const HUB_MAX_MESSAGE_BYTES = 1024 * 1024;
/** Frames a reader stream may have unacknowledged. */
export const HUB_CREDIT_WINDOW = 4;
/** A response larger than this is cut (design 3.5: 4 MB per response). */
export const HUB_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Per computer: live requests at once, and requests per minute. */
export const HUB_MAX_CONCURRENT_READS = 8;
export const HUB_MAX_READS_PER_MINUTE = 120;
/**
 * The channel's `input` op (a terminal's keystrokes, a click on the built-in
 * browser) has a lane of its own: reads in flight never hold one back, and a
 * person typing sends many small ones a minute.
 */
export const HUB_MAX_CONCURRENT_INPUTS = 8;
export const HUB_MAX_INPUTS_PER_MINUTE = 1_200;
/**
 * Per computer: new connections per 10 minutes when no live connection is
 * replaced (a flapping client is refused, not served), and connections that
 * replace a live one (a laptop waking up, a second window). Refused attempts
 * are never counted, and once a bound is hit one connection is still let in
 * per HUB_RECONNECT_FLOOR_MS, so the real app is never locked out for the
 * whole window.
 */
export const HUB_MAX_CONNECTS_PER_10_MIN = 30;
export const HUB_MAX_REPLACES_PER_10_MIN = 120;
export const HUB_RECONNECT_FLOOR_MS = 30_000;
/**
 * A computer tells the hub "this chat changed" (no content: a chat id and a counter) so the
 * user's open pages read it live. The hub passes at most one notice per chat this often.
 */
export const HUB_CHANGED_MIN_GAP_MS = 1_000;
/** Per user at the web Worker (best effort per isolate): live reads per minute. */
export const HUB_USER_READS_PER_MINUTE = 240;
/** Per user at the web Worker: the channel's inputs per minute (their own lane). */
export const HUB_USER_INPUTS_PER_MINUTE = 2_400;
/** From the request to the first frame ("your computer is slow to answer"), and between frames. */
export const HUB_FIRST_BYTE_MS = 10_000;
export const HUB_IDLE_MS = 60_000;
/** A device that asks for more time (the first-read approval) gets this much. */
export const HUB_HOLD_MAX_MS = 70_000;
/** How long the computer waits for a person to answer the first-read dialog before it denies. */
export const READ_APPROVAL_TIMEOUT_MS = 60_000;
/** The device's ping, the liveness it demands back, and the slow presence write. */
export const HUB_PING_MS = 25_000;
export const HUB_LIVENESS_MS = 70_000;
export const HUB_PRESENCE_MS = 5 * 60_000;
/** An online mark written by the hub is trusted this long past the last write (two presence intervals and a margin). */
export const HUB_ONLINE_WINDOW_MS = 2 * HUB_PRESENCE_MS + 60_000;
/** The transit queue: a send needs an online computer, so a row lives minutes. */
export const INBOX_TTL_MS = 10 * 60_000;
export const INBOX_MAX_SEALED_BYTES = 256 * 1024;
export const INBOX_MAX_PER_DEVICE = 50;

/** Close codes (a Durable Object may send 1000 or 3000 to 4999; 1005, 1006 and 1015 are never echoed). */
export const HUB_CLOSE = {
	normal: 1000,
	replaced: 4000,
	unauthorized: 4001,
	revoked: 4003,
	tooLarge: 4009,
	badFrame: 4010,
	rateLimited: 4029,
} as const;

/** What a computer reads of one chat for another device. */
export const CHAT_READ_OPS = [
	"page",
	"since",
	"subscribe",
	"detail",
	"blob",
	"canvas",
	"files",
	"titles",
] as const;

/**
 * What the web asks of a local-only user's computer as a whole (docs/design/
 * local-only-chats.md 4.3): its list of chats and project groups, a message
 * into a chat (or the first of a new one), Stop, and a place to start a chat.
 * Only for a user on the local-only rollout; the computer answers them from its
 * own store and the web keeps no record of them.
 */
export const COMPUTER_OPS = ["list", "send", "stop", "place"] as const;
/** The ones that change something on the computer (they need the person's remote-starts setting and the first-read approval). */
export const WRITE_OPS = ["send", "stop", "place"] as const;
export const isWriteOp = (op: string) =>
	(WRITE_OPS as readonly string[]).includes(op);
/** The envelope's chat id for an op that names none (the list, a place). */
export const COMPUTER_LIST_CHAT = "-";

/**
 * The web's typed channel to the app for one chat (src/domain/remote-channel.ts):
 * the request is sealed in `sealed` under `messageId`, so nothing new rides in
 * the arguments an app from before the channel would refuse to parse; such an
 * app answers the op itself with `bad-request` at once.
 */
export { CHANNEL_OPS };
export const isChannelOp = (op: string) =>
	(CHANNEL_OPS as readonly string[]).includes(op);

/** Every op a computer serves for another device. */
export const READ_OPS = [
	...CHAT_READ_OPS,
	...COMPUTER_OPS,
	...CHANNEL_OPS,
] as const;
export type ReadOp = (typeof READ_OPS)[number];
export const readOp = z.enum(READ_OPS);

/** Arguments by op. Everything is bounded; nothing here names a path outside the chat. */
export const readArgs = z
	.object({
		/** page: how many turns, and the oldest item the viewer holds. */
		turns: z.number().int().min(1).max(30).optional(),
		beforeId: z.string().min(1).max(128).optional(),
		/** since, subscribe: the revision the viewer holds. */
		rev: z.number().int().min(0).optional(),
		/** detail: one item; canvas: one canvas. */
		itemId: z.string().min(1).max(128).optional(),
		canvasId: z.string().min(1).max(128).optional(),
		/** blob: content hash and an optional byte range. */
		hash: z
			.string()
			.regex(/^[a-f0-9]{16,128}$/)
			.optional(),
		from: z.number().int().min(0).optional(),
		to: z.number().int().min(1).optional(),
		/** files: a path inside the chat's worktree (list when absent). */
		path: z.string().min(1).max(1024).optional(),
		/** titles: the chats to name (a computer's own sidebar rows). */
		chatIds: z.array(z.string().min(1).max(64)).max(200).optional(),
		/** list: a page of the computer's chats (an opaque cursor the computer gave), a title search. */
		cursor: z.string().min(1).max(128).optional(),
		limit: z.number().int().min(1).max(100).optional(),
		query: z.string().min(1).max(120).optional(),
		/** send: the message's id and the message sealed to the computer's key (base64url). */
		messageId: z
			.string()
			.regex(/^[A-Za-z0-9_-]{8,128}$/)
			.optional(),
		sealed: z.string().min(1).max(300_000).optional(),
		/** send (first message), place: a project the page knows and a folder id the computer's list gave (never a path). */
		newChat: z
			.object({
				projectId: z.string().min(1).max(128),
				folderId: z.string().min(1).max(128),
			})
			.strict()
			.optional(),
		/** send, place: whether the person's "other devices may start chats here" setting is on, as the edge signs it. */
		starts: z.boolean().optional(),
	})
	.strict();
export type ReadArgs = z.infer<typeof readArgs>;

/** Frames the hub sends to a computer. */
export const hubToDevice = z.discriminatedUnion("t", [
	z.object({
		t: z.literal("hello_ack"),
		window: z.number().int(),
		frameBytes: z.number().int(),
		pingMs: z.number().int(),
		presenceMs: z.number().int(),
		/** The ops this hub relays (absent from an older hub: the chat reads only). */
		ops: z.array(z.string().max(16)).max(32).optional(),
	}),
	z.object({
		t: z.literal("req"),
		reqId: z.string().min(8).max(64),
		envelope: z.string().max(1024),
		args: readArgs,
		window: z.number().int(),
	}),
	z.object({
		t: z.literal("credit"),
		reqId: z.string(),
		n: z.number().int().min(1).max(64),
	}),
	z.object({ t: z.literal("cancel"), reqId: z.string() }),
	/** Something waits for this computer: claim a turn, or fetch the sealed inbox. */
	z.object({
		t: z.literal("wake"),
		why: z.enum(["turn", "inbox", "settings"]),
	}),
	z.object({ t: z.literal("bye"), why: z.string().max(64) }),
]);
export type HubToDevice = z.infer<typeof hubToDevice>;

const capabilitiesShape = z.record(z.string(), z.unknown());

/** Frames a computer sends to the hub. */
export const deviceToHub = z.discriminatedUnion("t", [
	z.object({
		t: z.literal("hello"),
		running: z.number().int().min(0).max(64),
		name: z.string().max(120).optional(),
		platform: z.string().max(32).optional(),
		version: z.string().max(64).optional(),
		capabilities: capabilitiesShape.optional(),
		/** The computer's sealing public key (base64url), when it has one. */
		publicKey: z.string().max(64).optional(),
	}),
	z.object({
		t: z.literal("presence"),
		running: z.number().int().min(0).max(64),
		capabilities: capabilitiesShape.optional(),
		publicKey: z.string().max(64).optional(),
	}),
	/** A chat on this computer changed (its items or its state): content-free, a chat id and a counter. */
	z.object({
		t: z.literal("changed"),
		chatId: z.string().uuid(),
		n: z.number().int().min(0),
	}),
	/** More time for this request (a person is being asked to allow the read). */
	z.object({
		t: z.literal("hold"),
		reqId: z.string(),
		ms: z.number().int().min(1).max(HUB_HOLD_MAX_MS),
	}),
	z.object({ t: z.literal("chunk"), reqId: z.string(), data: z.string() }),
	z.object({
		t: z.literal("end"),
		reqId: z.string(),
		/** How long the computer took to serve it (milliseconds): shown to the viewer on the end line. */
		ms: z.number().int().min(0).max(3_600_000).optional(),
	}),
	z.object({
		t: z.literal("err"),
		reqId: z.string(),
		code: z.string().max(48),
	}),
]);
export type DeviceToHub = z.infer<typeof deviceToHub>;

/**
 * Why a read failed, as the viewer sees it (`{"t":"error","code":...}` as the
 * last line of the stream, or an HTTP status before the stream starts).
 */
export const READ_ERRORS = [
	"computer-off",
	"reads-off",
	"starts-off",
	"denied",
	"not-found",
	"bad-request",
	"expired",
	"replayed",
	"forbidden",
	"slow-computer",
	"idle",
	"too-large",
	"slow-viewer",
	"cancelled",
	"device-disconnected",
	"rate-limited",
	"busy",
	"unsupported",
	"internal",
	/** The channel: a request this app could not open or does not know (never `bad-request`, which says "an app from before the channel"). */
	"bad-input",
	/** The channel: the browser was revoked on the computer while the request ran. */
	"revoked",
	/** The channel: the chat has no folder on the computer yet. */
	"no-folder",
] as const;
export type ReadError = (typeof READ_ERRORS)[number];

/** The canonical text of arguments (sorted keys), the thing the envelope's digest covers. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object")
		return `{${Object.keys(value)
			.sort()
			.filter((key) => (value as Record<string, unknown>)[key] !== undefined)
			.map(
				(key) =>
					`${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
			)
			.join(",")}}`;
	return JSON.stringify(value) ?? "null";
}

export async function argsDigest(args: unknown) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(canonicalJson(args ?? {})),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/**
 * Splits text into pieces of at most `HUB_FRAME_BYTES` bytes of UTF-8, never
 * between the halves of a surrogate pair (each frame is encoded on its own).
 */
export function frameChunks(text: string, maxBytes = HUB_FRAME_BYTES) {
	const pieces: string[] = [];
	// 3 bytes per UTF-16 unit is the worst case for a BMP character; a pair is
	// 4 bytes for 2 units. Cutting by units/3 is always inside the limit.
	const units = Math.max(2, Math.floor(maxBytes / 3));
	let start = 0;
	while (start < text.length) {
		let end = Math.min(text.length, start + units);
		const last = text.charCodeAt(end - 1);
		if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
		pieces.push(text.slice(start, end));
		start = end;
	}
	return pieces;
}

/** One line of a read response (newline-delimited JSON). */
export type ReadLine =
	| { t: "result"; data: unknown }
	| { t: "delta"; data: unknown }
	| { t: "blob"; b64: string; last?: boolean }
	| { t: "ping" }
	| {
			t: "end";
			/**
			 * Where the time went, from the hub: until the computer's first data
			 * (`first`), until its end (`total`), and the computer's own time
			 * serving it (`computer`, when it says). Milliseconds, nothing else.
			 */
			ms?: { first?: number; total?: number; computer?: number };
	  }
	| { t: "error"; code: ReadError | string };

/**
 * Reads a relayed response: the lines up to the terminal one. A stream that
 * stops without `end` or `error` is reported as `device-disconnected` (the
 * truncation the spike found is silent otherwise).
 */
export async function* readLines(
	body: ReadableStream<Uint8Array>,
): AsyncGenerator<ReadLine> {
	const decoder = new TextDecoder();
	const reader = body.getReader();
	let buffered = "";
	let finished = false;
	try {
		for (;;) {
			const { done, value } = await reader.read().catch(() => ({
				done: true as const,
				value: undefined,
			}));
			if (value) buffered += decoder.decode(value, { stream: true });
			let newline = buffered.indexOf("\n");
			while (newline >= 0) {
				const line = buffered.slice(0, newline);
				buffered = buffered.slice(newline + 1);
				newline = buffered.indexOf("\n");
				if (!line) continue;
				const parsed = JSON.parse(line) as ReadLine;
				yield parsed;
				if (parsed.t === "end" || parsed.t === "error") {
					finished = true;
					return;
				}
			}
			if (done) break;
		}
	} finally {
		await reader.cancel().catch(() => undefined);
	}
	if (!finished) yield { t: "error", code: "device-disconnected" };
}
