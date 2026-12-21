import { z } from "zod";
import { TURN_BOX_PATHS } from "./turn-box-protocol";

/**
 * A box's HTTP calls to the edge, carried over its long-lived Worker socket
 * instead of one billed Worker request each (docs/turn-runner-boxes.md,
 * "Socket tunnel"). The socket's upgrade is the one request; every call after
 * it is a pair of frames, and the edge answers a frame by running the SAME
 * route an HTTP request would reach (turn-box-routes.ts), so authentication
 * (the grant or identity in the frame's authorization header, checked on every
 * frame), lease checks, revocation, idempotency and error codes are unchanged.
 *
 * Frames (JSON text, the type first):
 * - box to edge: `req` (a call), `req-cancel` (abort it: Stop, a timeout),
 *   `res-ack` (the box has consumed this many response chunks: the credit
 *   that lets the edge send more).
 * - edge to box: `res-head` (status and headers), `res-chunk` (numbered, base64
 *   body bytes, at most TURN_BOX_TUNNEL_CHUNK_BYTES), `res-end`, `res-error`.
 *
 * Ordering: a socket is ordered and chunks carry a number the box checks.
 * Backpressure: the edge never has more than TURN_BOX_TUNNEL_WINDOW chunks
 * unacknowledged, and stops reading the upstream body while the box is behind.
 * Cancel: `req-cancel` aborts the edge's request signal, which aborts the
 * upstream model request.
 */
export const TURN_BOX_TUNNEL_CHUNK_BYTES = 48 * 1024;
/** Chunks the edge may have sent beyond what the box acknowledged. */
export const TURN_BOX_TUNNEL_WINDOW = 32;
/** A request body larger than this is sent over HTTP instead (one frame holds it whole). */
export const TURN_BOX_TUNNEL_MAX_BODY_CHARS = 4 * 1024 * 1024;
/** Calls the edge runs at once for one socket. */
export const TURN_BOX_TUNNEL_MAX_IN_FLIGHT = 32;
/** Small response chunks are joined for this long before they are sent (fewer messages per streamed answer). */
export const TURN_BOX_TUNNEL_COALESCE_MS = 25;

const callId = z.string().min(1).max(64);
export const tunnelRequest = z.object({
	t: z.literal("req"),
	id: callId,
	path: z.string().min(1).max(256),
	headers: z.record(z.string().max(64), z.string().max(8192)),
	body: z.string().max(TURN_BOX_TUNNEL_MAX_BODY_CHARS).optional(),
});
export const tunnelBoxFrame = z.discriminatedUnion("t", [
	tunnelRequest,
	z.object({ t: z.literal("req-cancel"), id: callId }),
	z.object({
		t: z.literal("res-ack"),
		id: callId,
		upto: z.number().int().nonnegative(),
	}),
]);
export type TunnelRequestFrame = z.infer<typeof tunnelRequest>;

export const tunnelEdgeFrame = z.discriminatedUnion("t", [
	z.object({
		t: z.literal("res-head"),
		id: callId,
		status: z.number().int().min(200).max(599),
		headers: z.array(z.tuple([z.string(), z.string()])).max(200),
	}),
	z.object({
		t: z.literal("res-chunk"),
		id: callId,
		n: z.number().int().positive(),
		data: z.string(),
	}),
	z.object({ t: z.literal("res-end"), id: callId }),
	z.object({
		t: z.literal("res-error"),
		id: callId,
		message: z.string().max(300),
	}),
]);
export type TunnelEdgeFrame = z.infer<typeof tunnelEdgeFrame>;

const FRAME_START =
	/^\{"t":"(req|req-cancel|res-ack|res-head|res-chunk|res-end|res-error)"/;
/** Whether a socket message is a tunnel frame (the senders write `t` first), without parsing it. */
export function isTunnelFrameText(text: string) {
	return FRAME_START.test(text.slice(0, 32));
}

/** Paths a turn's socket tunnels (everything a grant reaches over HTTP but the socket and the VM routes). */
export const TURN_BOX_TUNNEL_TURN_PATHS: ReadonlySet<string> = new Set([
	TURN_BOX_PATHS.renew,
	TURN_BOX_PATHS.checkpoint,
	TURN_BOX_PATHS.progress,
	TURN_BOX_PATHS.finalize,
	TURN_BOX_PATHS.history,
	TURN_BOX_PATHS.reserve,
	TURN_BOX_PATHS.suggestion,
	TURN_BOX_PATHS.cancel,
	TURN_BOX_PATHS.port,
]);
/** Paths the box's own socket tunnels. */
export const TURN_BOX_TUNNEL_LINK_PATHS: ReadonlySet<string> = new Set([
	TURN_BOX_PATHS.register,
	TURN_BOX_PATHS.claim,
]);

export function isTunnelTurnPath(path: string) {
	return (
		TURN_BOX_TUNNEL_TURN_PATHS.has(path) ||
		path.startsWith(`${TURN_BOX_PATHS.model}/`)
	);
}

export function bytesToBase64(bytes: Uint8Array) {
	let text = "";
	for (let index = 0; index < bytes.length; index += 8192)
		text += String.fromCharCode(...bytes.subarray(index, index + 8192));
	return btoa(text);
}

export function base64ToBytes(text: string) {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++)
		bytes[index] = binary.charCodeAt(index);
	return bytes;
}
