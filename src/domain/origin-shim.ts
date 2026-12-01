import { z } from "zod";

/**
 * The signed route the edge Worker exposes to the Node origin
 * (docs/aws-origin-plan.md, "DO shim"): a Node process cannot reach a Durable
 * Object, so the few calls the origin needs from the chat's object travel as
 * one signed HTTP request each. Only the methods listed here exist; the route
 * is 404 unless ORIGIN_SHIM_SECRET (32+ characters) is set on both sides.
 *
 * Signature: hex HMAC-SHA256 over
 * `v1\n<method>\n<timestamp>\n<nonce>\n<sha256 of the body, hex>`, with the
 * timestamp (ms) and nonce (16-64 hex characters) sent beside it. A request is
 * accepted within SHIM_SKEW_MS of the Worker's clock and a nonce is accepted
 * once per isolate (the timestamp window bounds a replay across isolates).
 */
export const ORIGIN_SHIM_PREFIX = "/internal/origin/v1/";
export const SHIM_SKEW_MS = 30_000;
export const SHIM_TIMESTAMP_HEADER = "x-ytimesy-shim-ts";
export const SHIM_NONCE_HEADER = "x-ytimesy-shim-nonce";
export const SHIM_SIGNATURE_HEADER = "x-ytimesy-shim-signature";
export const SHIM_MAX_BODY_BYTES = 1024 * 1024;

const identity = z.object({
	userId: z.string().min(1).max(128),
	sessionId: z.string().min(1).max(128),
});

/** Each allowed call: its body and its answer. Nothing else is reachable. */
export const ORIGIN_SHIM_METHODS = {
	/** The chat's pinned Claude runner for a box's turn (ClaudeRunnerPlacement.assign). */
	"claude-runner-placement": {
		input: identity.extend({ candidate: z.string().min(1).max(256) }).strict(),
	},
	/** A box turn started or settled: the chat's crew and the user's hub hear it (noteBoxTurn). */
	"note-box-turn": {
		input: identity
			.extend({
				turnId: z.string().min(1).max(128),
				leaseId: z.string().max(128),
				turnStatus: z.string().min(1).max(64),
				items: z.array(z.unknown()).max(10_000),
			})
			.strict(),
	},
	/** Starts queued chat turns in their objects now (the admission sweep). */
	admit: { input: z.object({}).strict() },
	/** Runs the background job rows that are due (one by id, or the batch). */
	"run-jobs": {
		input: z.object({ id: z.string().min(1).max(256).optional() }).strict(),
	},
} as const;
export type OriginShimMethod = keyof typeof ORIGIN_SHIM_METHODS;
export const isOriginShimMethod = (name: string): name is OriginShimMethod =>
	Object.hasOwn(ORIGIN_SHIM_METHODS, name);

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer | Uint8Array) =>
	Array.from(new Uint8Array(bytes), (value) =>
		value.toString(16).padStart(2, "0"),
	).join("");

async function hmacKey(secret: string) {
	if (secret.length < 32)
		throw new Error("The origin shim secret must have at least 32 characters.");
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

async function material(
	method: string,
	timestamp: string,
	nonce: string,
	body: string,
) {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(body));
	return encoder.encode(
		`v1\n${method}\n${timestamp}\n${nonce}\n${hex(digest)}`,
	);
}

/** The three headers a call to `method` carries. */
export async function signOriginShimCall(
	secret: string,
	method: OriginShimMethod,
	body: string,
	now = Date.now(),
	nonce = hex(crypto.getRandomValues(new Uint8Array(16))),
) {
	const timestamp = String(now);
	const signature = await crypto.subtle.sign(
		"HMAC",
		await hmacKey(secret),
		await material(method, timestamp, nonce, body),
	);
	return {
		[SHIM_TIMESTAMP_HEADER]: timestamp,
		[SHIM_NONCE_HEADER]: nonce,
		[SHIM_SIGNATURE_HEADER]: hex(signature),
	};
}

/** The nonce to remember until `expiresAt`, or null when the call is not authentic. */
export async function verifyOriginShimCall(
	secret: string,
	method: OriginShimMethod,
	headers: Headers,
	body: string,
	now = Date.now(),
): Promise<{ nonce: string; expiresAt: number } | null> {
	const timestamp = headers.get(SHIM_TIMESTAMP_HEADER) ?? "";
	const nonce = headers.get(SHIM_NONCE_HEADER) ?? "";
	const signature = headers.get(SHIM_SIGNATURE_HEADER) ?? "";
	if (
		!/^\d{13}$/.test(timestamp) ||
		!/^[0-9a-f]{16,64}$/.test(nonce) ||
		!/^[0-9a-f]{64}$/.test(signature) ||
		Math.abs(now - Number(timestamp)) > SHIM_SKEW_MS
	)
		return null;
	const bytes = Uint8Array.from(signature.match(/../g) ?? [], (byte) =>
		Number.parseInt(byte, 16),
	);
	const ok = await crypto.subtle.verify(
		"HMAC",
		await hmacKey(secret),
		bytes,
		await material(method, timestamp, nonce, body),
	);
	return ok ? { nonce, expiresAt: Number(timestamp) + 2 * SHIM_SKEW_MS } : null;
}
