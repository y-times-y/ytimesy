/**
 * Signature of a call from the Node origin to the edge Worker's Durable Object
 * shim (`POST /do/v1/<class>/<id>/<method>`). Platform neutral (Web Crypto
 * only) so the Worker side verifies with the same code.
 *
 * Headers on every call:
 *   x-ytimesy-origin-timestamp  epoch milliseconds
 *   x-ytimesy-origin-nonce      random, one use (the Worker may remember it for the skew window)
 *   x-ytimesy-origin-signature  `v1=` + hex HMAC-SHA256(secret, material)
 * where material is the lines `v1`, timestamp, nonce, method, path (the URL
 * path, no query) and the hex SHA-256 of the exact body bytes, joined by "\n".
 */
export const ORIGIN_SIGNATURE_HEADER = "x-ytimesy-origin-signature";
export const ORIGIN_TIMESTAMP_HEADER = "x-ytimesy-origin-timestamp";
export const ORIGIN_NONCE_HEADER = "x-ytimesy-origin-nonce";
/** The Worker refuses a call whose timestamp is further than this from its clock. */
export const ORIGIN_SIGNATURE_SKEW_MS = 60_000;

const encoder = new TextEncoder();

const hex = (bytes: ArrayBuffer) =>
	Array.from(new Uint8Array(bytes), (value) =>
		value.toString(16).padStart(2, "0"),
	).join("");

export async function originSignatureMaterial(input: {
	timestamp: string;
	nonce: string;
	method: string;
	path: string;
	body: string;
}) {
	const digest = hex(
		await crypto.subtle.digest("SHA-256", encoder.encode(input.body)),
	);
	return [
		"v1",
		input.timestamp,
		input.nonce,
		input.method.toUpperCase(),
		input.path,
		digest,
	].join("\n");
}

async function hmacKey(secret: string, usage: "sign" | "verify") {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[usage],
	);
}

export async function signOriginCall(
	secret: string,
	input: Parameters<typeof originSignatureMaterial>[0],
) {
	const signature = await crypto.subtle.sign(
		"HMAC",
		await hmacKey(secret, "sign"),
		encoder.encode(await originSignatureMaterial(input)),
	);
	return `v1=${hex(signature)}`;
}

/** True when `signature` matches and the timestamp is within the skew window. */
export async function verifyOriginCall(
	secret: string,
	input: Parameters<typeof originSignatureMaterial>[0] & { signature: string },
	now = Date.now(),
) {
	const at = Number(input.timestamp);
	if (!Number.isFinite(at) || Math.abs(now - at) > ORIGIN_SIGNATURE_SKEW_MS)
		return false;
	const match = /^v1=([0-9a-f]{64})$/.exec(input.signature);
	if (!match) return false;
	const bytes = new Uint8Array(32);
	for (let index = 0; index < 32; index++)
		bytes[index] = Number.parseInt(
			match[1].slice(index * 2, index * 2 + 2),
			16,
		);
	return crypto.subtle.verify(
		"HMAC",
		await hmacKey(secret, "verify"),
		bytes,
		encoder.encode(await originSignatureMaterial(input)),
	);
}
